const express = require('express');
const router = express.Router();
const Workspace = require('../models/Workspace');
const User = require('../models/User');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { logTeamActivity } = require('../services/activity.service');
const { readCache, writeCache, invalidateCache } = require('../services/cache.service');

// 1. Create Workspace (Admin only)
router.post('/', authenticate, authorizeRoles(['Admin']), async (req, res) => {
    try {
        const { name, description } = req.body;

        if (!name || !name.trim()) {
            return res.status(400).json({ message: 'Workspace name is required.' });
        }

        // Resolves the undefined owner bug regardless of JWT signing payload
        const userId = req.user._id || req.user.id || req.user.userId;

        if (!userId) {
            return res.status(401).json({ message: 'User identification missing from token.' });
        }

        const workspace = await Workspace.create({
            name: name.trim(),
            description: description ? description.trim() : '',
            owner: userId,
            organization: req.user.organizationId || null,
            members: [userId]
        });
        await invalidateCache(workspace.organization, 'workspace');

        const populatedWorkspace = await Workspace.findById(workspace._id)
            .populate('owner', 'name email role')
            .populate('members', 'name email role');

        return res.status(201).json({
            message: 'Workspace created successfully.',
            workspace: populatedWorkspace
        });
    } catch (error) {
        // Handles duplicate workspace name
        if (error.code === 11000) {
            return res.status(400).json({
                message: 'A workspace with this name already exists. Please choose a different name.'
            });
        }

        // Catches missing fields or invalid ObjectId schemas
        if (error.name === 'ValidationError') {
            return res.status(400).json({ message: error.message });
        }

        console.error('Create workspace error:', error);
        return res.status(500).json({
            message: 'Internal server error.',
            details: error.message
        });
    }
});
// 2. Fetch all workspaces available to user
router.get('/', authenticate, async (req, res) => {
    try {
        const userId = req.user.id || req.user._id;
        const organization = req.user.organizationId;
        const query = {
            organization,
            $or: [{ owner: userId }, { members: userId }]
        };

        const cache = await readCache('workspaces', req.user);
        if (cache.data) {
            // Recheck access without fetching descriptions or populating member profiles.
            const visible = await Workspace.find(query, '_id updatedAt').lean();
            const saved = cache.data.workspaces;
            if (saved?.length === visible.length && visible.every((ws, i) =>
                saved[i]._id === String(ws._id) && saved[i].updatedAt === ws.updatedAt?.toISOString()
            )) {
                return res.json(cache.data);
            }
        }

        const workspaces = await Workspace.find(query)
            .populate({ path: 'owner', select: 'name email role', match: { organization } })
            .populate({ path: 'members', select: 'name email role', match: { organization } });
        await writeCache(cache, { workspaces });
        return res.json({ workspaces });
    } catch (error) {
        console.error('Fetch workspaces error:', error);
        return res.status(500).json({ message: 'Internal server error.' });
    }
});

// 3. Invite registered employee to workspace
router.post('/:id/members', authenticate, async (req, res) => {
    try {
        const { email } = req.body;
        const workspaceId = req.params.id;

        if (!email) {
            return res.status(400).json({ message: 'Employee corporate email is required.' });
        }

        const organization = req.user.organizationId;
        const workspace = await Workspace.findOne({ _id: workspaceId, organization });
        if (!workspace) {
            return res.status(404).json({ message: 'Workspace not found.' });
        }

        // Must be Owner or Admin to invite
        const userId = (req.user.id || req.user._id).toString();
        const isOwner = workspace.owner && workspace.owner.toString() === userId;
        const isAdmin = req.user.role === 'Admin';
        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: 'Only workspace owners or admins can invite members.' });
        }

        const userToAdd = await User.findOne({ email: email.toLowerCase(), organization });
        if (!userToAdd) {
            return res.status(404).json({ message: 'No registered employee found with this email.' });
        }

        const isMember = workspace.members.some(
            (m) => m.toString() === userToAdd._id.toString()
        );

        // here some is inbuilt JS function , here it is used to find that whether at least one element in the workspace.members array matches the new user's ID.
        if (isMember) {
            return res.status(400).json({ message: 'Employee is already a member of this workspace.' });
        }

        workspace.members.push(userToAdd._id);
        await workspace.save();
        await invalidateCache(organization, 'workspace');

        if (req.user.organizationId) {
            await logTeamActivity({
                organization: req.user.organizationId,
                actor: userId,
                eventType: 'workspace_membership_changed',
                targetType: 'User',
                targetId: userToAdd._id,
                targetLabel: userToAdd.name,
                workspace: workspace._id,
                summary: `Added ${userToAdd.name} to workspace "${workspace.name}"`
            });
        }

        const updatedWorkspace = await Workspace.findById(workspaceId)
            .populate({ path: 'owner', select: 'name email role', match: { organization } })
            .populate({ path: 'members', select: 'name email role', match: { organization } });

        return res.json({
            message: 'Employee added to workspace successfully.',
            workspace: updatedWorkspace
        });
    } catch (error) {
        console.error('Invite member error:', error);
        return res.status(500).json({ message: 'Internal server error.' });
    }
});

module.exports = router;
