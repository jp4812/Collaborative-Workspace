const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Department = require('../models/Department');
const Designation = require('../models/Designation');
const User = require('../models/User');
const Workspace = require('../models/Workspace');
const Task = require('../models/Task');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { logTeamActivity } = require('../services/activity.service');
const { invalidateCache } = require('../services/cache.service');

const DEFAULT_DESIGNATIONS = [
    { title: 'Software Developer', level: 2 },
    { title: 'Senior Developer', level: 3 },
    { title: 'Team Lead', level: 4 },
    { title: 'Project Manager', level: 5 },
    { title: 'UI/UX Designer', level: 2 },
    { title: 'Intern', level: 1 }
];

function getOrgId(req) {
    return req.user.organizationId || null;
}

async function ensureDefaultDesignations(orgId) {
    if (!orgId) return [];
    const count = await Designation.countDocuments({ organization: orgId });
    if (count === 0) {
        try {
            await Designation.insertMany(
                DEFAULT_DESIGNATIONS.map((d) => ({ ...d, organization: orgId })),
                { ordered: false }
            );
        } catch {
            // Ignore duplicate key races
        }
    }
    return Designation.find({ organization: orgId }).sort({ level: -1, title: 1 });
}

// ============================================================================
// DESIGNATIONS (Organization-scoped, separate from RBAC roles)
// ============================================================================

router.get('/designations', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ designations: [] });
        const designations = await ensureDefaultDesignations(orgId);
        return res.json({ designations });
    } catch (error) {
        console.error('Fetch designations error:', error);
        return res.status(500).json({ message: 'Failed to retrieve designations.' });
    }
});

router.post('/designations', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { title, level, description } = req.body;
        if (!title || !title.trim()) {
            return res.status(400).json({ message: 'Designation title is required.' });
        }

        const designation = await Designation.create({
            organization: orgId,
            title: title.trim(),
            level: Number(level) || 1,
            description: description ? description.trim() : ''
        });

        await invalidateCache(orgId, 'department');
        return res.status(201).json({ designation });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ message: 'A designation with this title already exists.' });
        }
        console.error('Create designation error:', error);
        return res.status(500).json({ message: 'Failed to create designation.' });
    }
});

router.delete('/designations/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const designation = await Designation.findOneAndDelete({ _id: req.params.id, organization: orgId });
        if (!designation) {
            return res.status(404).json({ message: 'Designation not found.' });
        }
        await User.updateMany({ organization: orgId, designation: designation._id }, { $set: { designation: null } });
        await invalidateCache(orgId, 'department');
        return res.json({ message: 'Designation removed.' });
    } catch (error) {
        console.error('Delete designation error:', error);
        return res.status(500).json({ message: 'Failed to delete designation.' });
    }
});

// ============================================================================
// DEPARTMENTS
// ============================================================================

router.get('/', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ departments: [] });

        const includeArchived = req.query.includeArchived === 'true';
        const filter = { organization: new mongoose.Types.ObjectId(orgId) };
        if (!includeArchived) filter.archived = false;

        const departments = await Department.find(filter)
            .populate('manager', 'name email avatarUrl role')
            .sort({ archived: 1, name: 1 })
            .lean();

        const deptIds = departments.map((d) => d._id);
        if (deptIds.length === 0) {
            return res.json({ departments: [] });
        }

        // Aggregate member counts & user IDs per department
        const usersInOrg = await User.find(
            { organization: orgId, status: { $ne: 'Deactivated' }, department: { $in: deptIds } },
            '_id department'
        ).lean();

        const userDeptMap = new Map();
        const deptMemberIds = new Map();
        for (const u of usersInOrg) {
            const dKey = u.department.toString();
            userDeptMap.set(u._id.toString(), dKey);
            if (!deptMemberIds.has(dKey)) deptMemberIds.set(dKey, []);
            deptMemberIds.get(dKey).push(u._id);
        }

        // Map workspaces associated with department members
        const orgWorkspaces = await Workspace.find({ organization: orgId }, '_id name members owner').lean();
        const deptWorkspacesMap = new Map();
        for (const ws of orgWorkspaces) {
            const participants = [ws.owner, ...(ws.members || [])].filter(Boolean).map((id) => id.toString());
            const touchedDepts = new Set();
            for (const uid of participants) {
                const dKey = userDeptMap.get(uid);
                if (dKey) touchedDepts.add(dKey);
            }
            for (const dKey of touchedDepts) {
                if (!deptWorkspacesMap.has(dKey)) deptWorkspacesMap.set(dKey, []);
                deptWorkspacesMap.get(dKey).push({ _id: ws._id, name: ws.name });
            }
        }

        // Aggregate task counts by assigned user in org
        const allUserIds = usersInOrg.map((u) => u._id);
        const taskStats = allUserIds.length
            ? await Task.aggregate([
                { $match: { assignedTo: { $in: allUserIds } } },
                {
                    $group: {
                        _id: { user: '$assignedTo', status: '$status' },
                        count: { $sum: 1 }
                    }
                }
            ])
            : [];

        const deptTaskCounts = new Map();
        for (const row of taskStats) {
            const dKey = userDeptMap.get(row._id.user.toString());
            if (!dKey) continue;
            if (!deptTaskCounts.has(dKey)) {
                deptTaskCounts.set(dKey, { active: 0, completed: 0, total: 0 });
            }
            const bucket = deptTaskCounts.get(dKey);
            bucket.total += row.count;
            if (row._id.status === 'Completed') bucket.completed += row.count;
            else bucket.active += row.count;
        }

        const enriched = departments.map((dept) => {
            const dKey = dept._id.toString();
            const counts = deptTaskCounts.get(dKey) || { active: 0, completed: 0, total: 0 };
            const completionRate = counts.total > 0 ? Math.round((counts.completed / counts.total) * 100) : 0;
            return {
                ...dept,
                memberCount: (deptMemberIds.get(dKey) || []).length,
                workspaces: deptWorkspacesMap.get(dKey) || [],
                activeTaskCount: counts.active,
                completedTaskCount: counts.completed,
                totalTaskCount: counts.total,
                completionRate
            };
        });

        return res.json({ departments: enriched });
    } catch (error) {
        console.error('Fetch departments error:', error);
        return res.status(500).json({ message: 'Failed to retrieve departments.' });
    }
});

router.get('/:id', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid department ID.' });
        }

        const department = await Department.findOne({ _id: req.params.id, organization: orgId })
            .populate('manager', 'name email avatarUrl role')
            .lean();
        if (!department) {
            return res.status(404).json({ message: 'Department not found.' });
        }

        const members = await User.find(
            { organization: orgId, department: department._id, status: { $ne: 'Deactivated' } },
            'name email role avatarUrl designation availability joiningDate'
        )
            .populate('designation', 'title level')
            .sort({ name: 1 })
            .lean();

        const memberIds = members.map((m) => m._id);
        const memberIdStrings = new Set(memberIds.map((id) => id.toString()));

        const orgWorkspaces = await Workspace.find({ organization: orgId }, '_id name description members owner').lean();
        const workspaces = orgWorkspaces
            .filter((ws) => {
                const participants = [ws.owner, ...(ws.members || [])].filter(Boolean).map((id) => id.toString());
                return participants.some((uid) => memberIdStrings.has(uid));
            })
            .map((ws) => ({ _id: ws._id, name: ws.name, description: ws.description }));

        const taskAgg = memberIds.length
            ? await Task.aggregate([
                { $match: { assignedTo: { $in: memberIds } } },
                { $group: { _id: '$status', count: { $sum: 1 } } }
            ])
            : [];

        const taskSummary = { toDo: 0, inProgress: 0, inReview: 0, completed: 0, active: 0, total: 0 };
        for (const t of taskAgg) {
            taskSummary.total += t.count;
            if (t._id === 'To Do') taskSummary.toDo = t.count;
            else if (t._id === 'In Progress') taskSummary.inProgress = t.count;
            else if (t._id === 'In Review') taskSummary.inReview = t.count;
            else if (t._id === 'Completed') taskSummary.completed = t.count;
        }
        taskSummary.active = taskSummary.toDo + taskSummary.inProgress + taskSummary.inReview;

        return res.json({ department, members, workspaces, taskSummary });
    } catch (error) {
        console.error('Department detail error:', error);
        return res.status(500).json({ message: 'Failed to retrieve department details.' });
    }
});

router.post('/', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { name, description, icon, color, managerId } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ message: 'Department name is required.' });
        }

        let validManager = null;
        if (managerId) {
            const mgr = await User.findOne({ _id: managerId, organization: orgId, status: { $ne: 'Deactivated' } });
            if (!mgr) {
                return res.status(400).json({ message: 'Selected manager must belong to your organization.' });
            }
            validManager = mgr._id;
        }

        const department = await Department.create({
            organization: orgId,
            name: name.trim(),
            description: description ? description.trim() : '',
            icon: icon ? icon.trim() : 'bi-diagram-3',
            color: color ? color.trim() : '#3b2fd9',
            manager: validManager,
            createdBy: req.user.id
        });
        await invalidateCache(orgId, 'department');

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id,
            eventType: 'department_created',
            targetType: 'Department',
            targetId: department._id,
            targetLabel: department.name,
            department: department._id,
            summary: `Created department "${department.name}"`
        });

        const populated = await Department.findById(department._id).populate('manager', 'name email avatarUrl role');
        return res.status(201).json({ department: populated });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ message: 'A department with this name already exists.' });
        }
        console.error('Create department error:', error);
        return res.status(500).json({ message: 'Failed to create department.' });
    }
});

router.patch('/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const department = await Department.findOne({ _id: req.params.id, organization: orgId });
        if (!department) {
            return res.status(404).json({ message: 'Department not found.' });
        }

        const { name, description, icon, color, managerId, archived } = req.body;
        if (name !== undefined) {
            if (!name.trim()) return res.status(400).json({ message: 'Department name cannot be empty.' });
            department.name = name.trim();
        }
        if (description !== undefined) department.description = String(description).trim();
        if (icon !== undefined) department.icon = String(icon).trim() || 'bi-diagram-3';
        if (color !== undefined) department.color = String(color).trim() || '#3b2fd9';
        if (archived !== undefined) department.archived = Boolean(archived);

        if (managerId !== undefined) {
            if (!managerId) {
                department.manager = null;
            } else {
                const mgr = await User.findOne({ _id: managerId, organization: orgId, status: { $ne: 'Deactivated' } });
                if (!mgr) {
                    return res.status(400).json({ message: 'Selected manager must belong to your organization.' });
                }
                department.manager = mgr._id;
            }
        }

        await department.save();
        await invalidateCache(orgId, 'department');

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id,
            eventType: 'department_updated',
            targetType: 'Department',
            targetId: department._id,
            targetLabel: department.name,
            department: department._id,
            summary: archived === true
                ? `Archived department "${department.name}"`
                : `Updated department "${department.name}"`
        });

        const populated = await Department.findById(department._id).populate('manager', 'name email avatarUrl role');
        return res.json({ department: populated });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ message: 'A department with this name already exists.' });
        }
        console.error('Update department error:', error);
        return res.status(500).json({ message: 'Failed to update department.' });
    }
});

router.post('/:id/members', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const { userId, action } = req.body;
        const department = await Department.findOne({ _id: req.params.id, organization: orgId });
        if (!department) {
            return res.status(404).json({ message: 'Department not found.' });
        }

        const targetUser = await User.findOne({ _id: userId, organization: orgId });
        if (!targetUser) {
            return res.status(404).json({ message: 'Employee not found in your organization.' });
        }

        if (action === 'remove') {
            if (targetUser.department && targetUser.department.toString() === department._id.toString()) {
                targetUser.department = null;
                await targetUser.save();
            }
            if (department.manager && department.manager.toString() === targetUser._id.toString()) {
                department.manager = null;
                await department.save();
            }
            await logTeamActivity({
                organization: orgId,
                actor: req.user.id,
                eventType: 'department_assigned',
                targetType: 'User',
                targetId: targetUser._id,
                targetLabel: targetUser.name,
                department: department._id,
                summary: `Removed ${targetUser.name} from ${department.name}`
            });
        } else {
            targetUser.department = department._id;
            await targetUser.save();
            await logTeamActivity({
                organization: orgId,
                actor: req.user.id,
                eventType: 'department_assigned',
                targetType: 'User',
                targetId: targetUser._id,
                targetLabel: targetUser.name,
                department: department._id,
                summary: `Assigned ${targetUser.name} to ${department.name}`
            });
        }

        await invalidateCache(orgId, 'department');
        return res.json({ message: 'Department membership updated.' });
    } catch (error) {
        console.error('Department membership error:', error);
        return res.status(500).json({ message: 'Failed to update department membership.' });
    }
});

router.delete('/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const department = await Department.findOne({ _id: req.params.id, organization: orgId });
        if (!department) {
            return res.status(404).json({ message: 'Department not found.' });
        }

        // Safely unlink users without deleting employees, workspaces, or historical tasks
        await User.updateMany({ organization: orgId, department: department._id }, { $set: { department: null } });
        await Department.deleteOne({ _id: department._id });
        await invalidateCache(orgId, 'department');

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id,
            eventType: 'department_updated',
            targetType: 'Department',
            targetId: department._id,
            targetLabel: department.name,
            summary: `Removed department "${department.name}"`,
            visibility: 'admin'
        });

        return res.json({ message: 'Department removed safely without affecting employees or tasks.' });
    } catch (error) {
        console.error('Delete department error:', error);
        return res.status(500).json({ message: 'Failed to delete department.' });
    }
});

module.exports = router;
