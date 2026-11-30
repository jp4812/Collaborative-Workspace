const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Announcement = require('../models/Announcement');
const User = require('../models/User');
const Workspace = require('../models/Workspace');
const Department = require('../models/Department');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { logTeamActivity } = require('../services/activity.service');

// ============================================================================
// 1. LIST ANNOUNCEMENTS (AUDIENCE-SCOPED)
// ============================================================================

router.get('/', authenticate, async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        if (!orgId) return res.json({ announcements: [] });

        const userId = req.user.id || req.user._id;
        const isAdmin = req.user.role === 'Admin';
        const now = new Date();

        const [caller, workspaces] = await Promise.all([
            User.findById(userId, 'department').lean(),
            Workspace.find({ organization: orgId, $or: [{ owner: userId }, { members: userId }] }, '_id').lean()
        ]);

        const workspaceIds = workspaces.map((w) => w._id);
        const query = {
            organization: new mongoose.Types.ObjectId(orgId),
            archived: req.query.includeArchived === 'true' && isAdmin ? { $in: [true, false] } : false
        };

        if (!isAdmin) {
            query.publishAt = { $lte: now };
            query.$and = [
                { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
                {
                    $or: [
                        { audienceType: 'organization' },
                        ...(caller?.department ? [{ audienceType: 'department', targetDepartment: caller.department }] : []),
                        ...(workspaceIds.length ? [{ audienceType: 'workspace', targetWorkspace: { $in: workspaceIds } }] : [])
                    ]
                }
            ];
        }

        const announcements = await Announcement.find(query)
            .populate('author', 'name email avatarUrl role')
            .populate('targetDepartment', 'name color')
            .populate('targetWorkspace', 'name')
            .sort({ pinned: -1, publishAt: -1, createdAt: -1 })
            .lean();

        const formatted = announcements.map((a) => {
            const ackList = a.acknowledgments || [];
            const acknowledgedByMe = ackList.some((ack) => ack.user && ack.user.toString() === userId.toString());
            return {
                ...a,
                acknowledgedByMe,
                acknowledgmentCount: ackList.length
            };
        });

        const unreadOnly = req.query.unreadOnly === 'true';
        const result = unreadOnly ? formatted.filter((a) => !a.acknowledgedByMe) : formatted;

        return res.json({ announcements: result });
    } catch (error) {
        console.error('List announcements error:', error);
        return res.status(500).json({ message: 'Failed to retrieve announcements.' });
    }
});

// ============================================================================
// 2. CREATE ANNOUNCEMENT (ADMIN ONLY)
// ============================================================================

router.post('/', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const {
            title,
            content,
            audienceType = 'organization',
            targetDepartment,
            targetWorkspace,
            priority = 'Normal',
            pinned = false,
            publishAt,
            expiresAt,
            acknowledgmentRequired = false
        } = req.body;

        if (!title || !title.trim() || !content || !content.trim()) {
            return res.status(400).json({ message: 'Announcement title and content are required.' });
        }

        let validDept = null;
        let validWs = null;

        if (audienceType === 'department') {
            const dept = await Department.findOne({ _id: targetDepartment, organization: orgId });
            if (!dept) return res.status(400).json({ message: 'Valid target department is required.' });
            validDept = dept._id;
        } else if (audienceType === 'workspace') {
            const ws = await Workspace.findOne({ _id: targetWorkspace, organization: orgId });
            if (!ws) return res.status(400).json({ message: 'Valid target workspace is required.' });
            validWs = ws._id;
        }

        const announcement = await Announcement.create({
            organization: orgId,
            title: title.trim(),
            content: content.trim(),
            author: req.user.id || req.user._id,
            audienceType: ['organization', 'department', 'workspace'].includes(audienceType) ? audienceType : 'organization',
            targetDepartment: validDept,
            targetWorkspace: validWs,
            priority: ['Normal', 'Important', 'Urgent'].includes(priority) ? priority : 'Normal',
            pinned: Boolean(pinned),
            publishAt: publishAt ? new Date(publishAt) : new Date(),
            expiresAt: expiresAt ? new Date(expiresAt) : null,
            acknowledgmentRequired: Boolean(acknowledgmentRequired)
        });

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id || req.user._id,
            eventType: 'announcement_published',
            targetType: 'Announcement',
            targetId: announcement._id,
            targetLabel: announcement.title,
            department: validDept,
            workspace: validWs,
            summary: `Published announcement "${announcement.title}"`
        });

        const populated = await Announcement.findById(announcement._id)
            .populate('author', 'name email avatarUrl role')
            .populate('targetDepartment', 'name color')
            .populate('targetWorkspace', 'name')
            .lean();

        return res.status(201).json({
            message: 'Announcement published.',
            announcement: { ...populated, acknowledgedByMe: false, acknowledgmentCount: 0 }
        });
    } catch (error) {
        console.error('Create announcement error:', error);
        return res.status(500).json({ message: 'Failed to create announcement.' });
    }
});

// ============================================================================
// 3. UPDATE / PIN / ARCHIVE ANNOUNCEMENT (ADMIN ONLY)
// ============================================================================

router.patch('/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        const announcement = await Announcement.findOne({ _id: req.params.id, organization: orgId });
        if (!announcement) {
            return res.status(404).json({ message: 'Announcement not found.' });
        }

        const { title, content, priority, pinned, archived, expiresAt, acknowledgmentRequired } = req.body;
        if (title !== undefined && title.trim()) announcement.title = title.trim();
        if (content !== undefined && content.trim()) announcement.content = content.trim();
        if (priority !== undefined && ['Normal', 'Important', 'Urgent'].includes(priority)) announcement.priority = priority;
        if (pinned !== undefined) announcement.pinned = Boolean(pinned);
        if (archived !== undefined) announcement.archived = Boolean(archived);
        if (expiresAt !== undefined) announcement.expiresAt = expiresAt ? new Date(expiresAt) : null;
        if (acknowledgmentRequired !== undefined) announcement.acknowledgmentRequired = Boolean(acknowledgmentRequired);

        await announcement.save();
        return res.json({ message: 'Announcement updated.', announcement });
    } catch (error) {
        console.error('Update announcement error:', error);
        return res.status(500).json({ message: 'Failed to update announcement.' });
    }
});

router.delete('/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        const deleted = await Announcement.findOneAndDelete({ _id: req.params.id, organization: orgId });
        if (!deleted) return res.status(404).json({ message: 'Announcement not found.' });
        return res.json({ message: 'Announcement deleted.' });
    } catch (error) {
        console.error('Delete announcement error:', error);
        return res.status(500).json({ message: 'Failed to delete announcement.' });
    }
});

// ============================================================================
// 4. ACKNOWLEDGE ANNOUNCEMENT (ANY AUTHORIZED EMPLOYEE)
// ============================================================================

router.post('/:id/acknowledge', authenticate, async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        const userId = req.user.id || req.user._id;
        const announcement = await Announcement.findOne({ _id: req.params.id, organization: orgId });
        if (!announcement) {
            return res.status(404).json({ message: 'Announcement not found.' });
        }

        const already = announcement.acknowledgments.some((a) => a.user && a.user.toString() === userId.toString());
        if (!already) {
            announcement.acknowledgments.push({ user: userId, acknowledgedAt: new Date() });
            await announcement.save();
        }

        return res.json({
            message: 'Announcement acknowledged.',
            acknowledgmentCount: announcement.acknowledgments.length
        });
    } catch (error) {
        console.error('Acknowledge announcement error:', error);
        return res.status(500).json({ message: 'Failed to acknowledge announcement.' });
    }
});

module.exports = router;
