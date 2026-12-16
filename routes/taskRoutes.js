const express = require('express');
const router = express.Router();
const Task = require('../models/Task');
const Workspace = require('../models/Workspace');
const User = require('../models/User');
const { authenticate } = require('../middleware/auth');
const { recommendAssignees } = require('../services/recommendation.service');
const { logTeamActivity } = require('../services/activity.service');
const { readCache, writeCache, invalidateCache } = require('../services/cache.service');

function canAccessWorkspace(workspace, user) {
    return user.role === 'Admin' || String(workspace.owner) === user.id ||
        workspace.members.some(member => String(member) === user.id);
}

// 0. Smart Task Assignment Recommendations (Advisory)
router.get('/recommend', authenticate, async (req, res) => {
    try {
        const { workspaceId, skills = '', departmentId = '' } = req.query;
        if (!workspaceId) {
            return res.status(400).json({ message: 'workspaceId is required.' });
        }

        const requiredSkills = skills
            ? String(skills).split(',').map((s) => s.trim()).filter(Boolean)
            : [];

        const recommendations = await recommendAssignees({
            organizationId: req.user.organizationId || null,
            workspaceId,
            requiredSkills,
            departmentId: departmentId || null
        });

        return res.json({ recommendations });
    } catch (error) {
        console.error('Task recommendation error:', error);
        return res.status(error.status || 500).json({
            message: error.message || 'Failed to generate assignee recommendations.'
        });
    }
});

// 1. Get all tasks for a workspace
router.get('/workspace/:workspaceId', authenticate, async (req, res) => {
    try {
        const { workspaceId } = req.params;

        const organization = req.user.organizationId;
        const workspace = await Workspace.findOne({ _id: workspaceId, organization });
        if (!workspace) {
            return res.status(404).json({ message: 'Workspace not found.' });
        }

        if (!canAccessWorkspace(workspace, req.user)) {
            return res.status(403).json({ message: 'Access denied to this workspace.' });
        }

        // Both the dashboard counters and analytics charts use this same task list.
        const cache = await readCache('analytics', req.user, { workspaceId: workspace._id });
        if (cache.data) return res.json(cache.data);

        const tasks = await Task.find({ workspace: workspace._id })
            .populate({ path: 'assignedTo', select: 'name email role', match: { organization } })
            .populate({ path: 'createdBy', select: 'name email', match: { organization } });
        await writeCache(cache, { tasks });
        res.json({ tasks });
    } catch (error) {
        console.error('Fetch tasks error:', error);
        res.status(500).json({ message: 'Failed to retrieve workspace tasks.' });
    }
});

// 2. Create Task or Log Daily Work
router.post('/', authenticate, async (req, res) => {
    try {
        const { title, description, priority, assignedTo, workspace, status, dueDate, estimatedHours, requiredSkills } = req.body;

        if (!title || !workspace) {
            return res.status(400).json({ message: 'Title and workspace ID are required.' });
        }

        const organization = req.user.organizationId;
        const targetWorkspace = await Workspace.findOne({ _id: workspace, organization });
        if (!targetWorkspace) {
            return res.status(404).json({ message: 'Workspace not found.' });
        }
        if (!canAccessWorkspace(targetWorkspace, req.user)) {
            return res.status(403).json({ message: 'Access denied to this workspace.' });
        }

        let validAssignee = null;
        if (assignedTo) {
            if (typeof assignedTo === 'string' && assignedTo.trim() !== '') {
                validAssignee = assignedTo.trim();
            } else if (typeof assignedTo === 'object' && (assignedTo._id || assignedTo.id)) {
                validAssignee = (assignedTo._id || assignedTo.id).toString();
            }
        }

        if (validAssignee && !await User.exists({ _id: validAssignee, organization })) {
            return res.status(400).json({ message: 'Invalid assignee.' });
        }
        const userId = req.user.id || req.user._id;
        const parsedSkills = Array.isArray(requiredSkills)
            ? requiredSkills.map((s) => String(s).trim()).filter(Boolean)
            : (typeof requiredSkills === 'string'
                ? requiredSkills.split(',').map((s) => s.trim()).filter(Boolean)
                : []);

        const newTask = await Task.create({
            title,
            description,
            priority: priority || 'Medium',
            assignedTo: validAssignee,
            workspace,
            createdBy: userId,
            status: status || 'To Do',
            dueDate: dueDate ? new Date(dueDate) : null,
            estimatedHours: estimatedHours !== undefined && estimatedHours !== '' && estimatedHours !== null ? Number(estimatedHours) : null,
            requiredSkills: parsedSkills
        });
        await invalidateCache(organization, 'task');

        const populatedTask = await Task.findById(newTask._id)
            .populate('assignedTo', 'name email role');

        if (validAssignee && req.user.organizationId) {
            await logTeamActivity({
                organization: req.user.organizationId,
                actor: userId,
                eventType: 'task_assigned',
                targetType: 'Task',
                targetId: newTask._id,
                targetLabel: newTask.title,
                workspace: targetWorkspace._id,
                summary: `Assigned "${newTask.title}" to ${populatedTask.assignedTo?.name || 'team member'}`
            });
        }

        res.status(201).json(populatedTask);
    } catch (error) {
        console.error('Task creation error:', error);
        res.status(500).json({ message: 'Failed to create task.' });
    }
});

// 3. Update Task Status (Drag and Drop)
router.patch('/:id/status', authenticate, async (req, res) => {
    try {
        const { status } = req.body;
        const validStatuses = ['To Do', 'In Progress', 'In Review', 'Completed'];

        if (!validStatuses.includes(status)) {
            return res.status(400).json({ message: 'Invalid task status.' });
        }

        const organization = req.user.organizationId;
        const task = await Task.findById(req.params.id);
        const workspace = task && await Workspace.findOne({ _id: task.workspace, organization });
        if (!workspace) {
            return res.status(404).json({ message: 'Task not found.' });
        }
        if (!canAccessWorkspace(workspace, req.user)) {
            return res.status(403).json({ message: 'Access denied to this workspace.' });
        }
        task.status = status;
        await task.save();
        await invalidateCache(organization, 'task');
        await task.populate({ path: 'assignedTo', select: 'name email', match: { organization } });

        if (status === 'Completed' && req.user.organizationId) {
            await logTeamActivity({
                organization: req.user.organizationId,
                actor: req.user.id || req.user._id,
                eventType: 'task_completed',
                targetType: 'Task',
                targetId: task._id,
                targetLabel: task.title,
                workspace: task.workspace,
                summary: `Completed task "${task.title}"`
            });
        }

        res.json(task);
    } catch (error) {
        console.error('Update status error:', error);
        res.status(500).json({ message: 'Failed to update task status.' });
    }
});

// 4. Update Task Details (Admin or Workspace Owner Only)
router.put('/:id', authenticate, async (req, res) => {
    try {
        const { title, description, priority, assignedTo, dueDate, estimatedHours, requiredSkills } = req.body;
        const task = await Task.findById(req.params.id);

        if (!task) {
            return res.status(404).json({ message: 'Task not found.' });
        }

        const userId = (req.user.id || req.user._id).toString();
        const organization = req.user.organizationId;
        const workspace = await Workspace.findOne({ _id: task.workspace, organization });
        if (!workspace) return res.status(404).json({ message: 'Task not found.' });
        const isOwner = workspace && workspace.owner && workspace.owner.toString() === userId;
        const isAdmin = req.user.role === 'Admin';

        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: 'Only Admins or Workspace Owners can edit task details.' });
        }

        let validAssignee = null;
        if (assignedTo) {
            if (typeof assignedTo === 'string' && assignedTo.trim() !== '') {
                validAssignee = assignedTo.trim();
            } else if (typeof assignedTo === 'object' && (assignedTo._id || assignedTo.id)) {
                validAssignee = (assignedTo._id || assignedTo.id).toString();
            }
        }

        if (validAssignee && !await User.exists({ _id: validAssignee, organization })) {
            return res.status(400).json({ message: 'Invalid assignee.' });
        }
        const prevAssignee = task.assignedTo ? task.assignedTo.toString() : null;
        task.title = title || task.title;
        task.description = description !== undefined ? description : task.description;
        task.priority = priority || task.priority;
        task.assignedTo = validAssignee;
        if (dueDate !== undefined) task.dueDate = dueDate ? new Date(dueDate) : null;
        if (estimatedHours !== undefined) {
            task.estimatedHours = estimatedHours !== '' && estimatedHours !== null ? Number(estimatedHours) : null;
        }
        if (requiredSkills !== undefined) {
            task.requiredSkills = Array.isArray(requiredSkills)
                ? requiredSkills.map((s) => String(s).trim()).filter(Boolean)
                : String(requiredSkills).split(',').map((s) => s.trim()).filter(Boolean);
        }

        await task.save();
        await invalidateCache(organization, 'task');

        const updatedTask = await Task.findById(task._id).populate('assignedTo', 'name email');
        if (validAssignee && validAssignee !== prevAssignee && req.user.organizationId) {
            await logTeamActivity({
                organization: req.user.organizationId,
                actor: userId,
                eventType: 'task_assigned',
                targetType: 'Task',
                targetId: task._id,
                targetLabel: task.title,
                workspace: task.workspace,
                summary: `Assigned "${task.title}" to ${updatedTask.assignedTo?.name || 'team member'}`
            });
        }
        res.json(updatedTask);
    } catch (error) {
        console.error('Update task error:', error);
        res.status(500).json({ message: 'Failed to edit task.' });
    }
});

// 5. Delete Task (Admin or Workspace Owner Only)
router.delete('/:id', authenticate, async (req, res) => {
    try {
        const task = await Task.findById(req.params.id);
        if (!task) {
            return res.status(404).json({ message: 'Task not found.' });
        }

        const userId = (req.user.id || req.user._id).toString();
        const organization = req.user.organizationId;
        const workspace = await Workspace.findOne({ _id: task.workspace, organization });
        if (!workspace) return res.status(404).json({ message: 'Task not found.' });
        const isOwner = workspace && workspace.owner && workspace.owner.toString() === userId;
        const isAdmin = req.user.role === 'Admin';

        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: 'Only Admins or Workspace Owners can delete tasks.' });
        }

        await Task.findByIdAndDelete(req.params.id);
        await invalidateCache(organization, 'task');
        res.json({ message: 'Task deleted successfully.' });
    } catch (error) {
        console.error('Delete task error:', error);
        res.status(500).json({ message: 'Failed to delete task.' });
    }
});

module.exports = router;
