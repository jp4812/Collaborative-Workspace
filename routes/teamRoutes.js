const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const User = require('../models/User');
const Organization = require('../models/Organization');
const Department = require('../models/Department');
const Designation = require('../models/Designation');
const Workspace = require('../models/Workspace');
const Task = require('../models/Task');
const Invitation = require('../models/Invitation');
const TeamActivity = require('../models/TeamActivity');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { logTeamActivity } = require('../services/activity.service');
const { readCache, writeCache, invalidateCache } = require('../services/cache.service');

const VALID_AVAILABILITY = ['Available', 'Busy', 'Focus Mode', 'On Leave'];
const VALID_SKILL_LEVELS = ['Beginner', 'Intermediate', 'Advanced', 'Expert'];

function getOrgId(req) {
    return req.user.organizationId || null;
}

function resolveEffectiveAvailability(avail) {
    if (!avail || !avail.status) return { status: 'Available', message: '', expiresAt: null };
    if (avail.expiresAt && new Date(avail.expiresAt) <= new Date()) {
        return { status: 'Available', message: '', expiresAt: null };
    }
    return {
        status: VALID_AVAILABILITY.includes(avail.status) ? avail.status : 'Available',
        message: avail.message || '',
        expiresAt: avail.expiresAt || null,
        updatedAt: avail.updatedAt || null
    };
}

/**
 * Prevent circular reporting relationships (A -> B -> C -> A) and self-assignment.
 */
async function wouldCreateManagerCycle(userId, proposedManagerId, orgId) {
    if (!proposedManagerId) return false;
    if (userId.toString() === proposedManagerId.toString()) return true;

    const visited = new Set([userId.toString()]);
    let cursor = proposedManagerId.toString();
    let depth = 0;

    while (cursor && depth < 30) {
        if (visited.has(cursor)) return true;
        visited.add(cursor);
        const mgr = await User.findOne({ _id: cursor, organization: orgId }, 'reportingManager').lean();
        if (!mgr || !mgr.reportingManager) break;
        cursor = mgr.reportingManager.toString();
        depth++;
    }
    return false;
}

// ============================================================================
// 1. OVERVIEW METRICS
// ============================================================================

router.get('/overview', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) {
            return res.json({
                totalMembers: 0,
                activeEmployees: 0,
                totalDepartments: 0,
                pendingInvitations: 0,
                availableEmployees: 0
            });
        }

        const cache = await readCache('dashboard', req.user);
        if (cache.data) return res.json(cache.data);

        const now = new Date();
        const [users, totalDepartments, pendingInvitations] = await Promise.all([
            User.find({ organization: orgId }, 'status availability').lean(),
            Department.countDocuments({ organization: orgId, archived: false }),
            Invitation.countDocuments({
                organization: orgId,
                status: 'Pending',
                expiresAt: { $gt: now }
            })
        ]);

        const totalMembers = users.length;
        const activeUsers = users.filter((u) => u.status !== 'Deactivated');
        const availableEmployees = activeUsers.filter((u) => {
            const eff = resolveEffectiveAvailability(u.availability);
            return eff.status === 'Available';
        }).length;

        const stats = {
            totalMembers,
            activeEmployees: activeUsers.length,
            totalDepartments,
            pendingInvitations,
            availableEmployees
        };
        await writeCache(cache, stats);
        return res.json(stats);
    } catch (error) {
        console.error('Team overview error:', error);
        return res.status(500).json({ message: 'Failed to load team overview.' });
    }
});

// ============================================================================
// 2. EMPLOYEE DIRECTORY (SEARCH, FILTER, SORT, PAGINATE, AGGREGATED TASKS)
// ============================================================================

router.get('/members', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ members: [], total: 0, page: 1, totalPages: 1 });

        const {
            search = '',
            department = '',
            role = '',
            availability = '',
            status = 'Active',
            skill = '',
            sortBy = 'name',
            sortOrder = 'asc',
            page = '1',
            limit = '20'
        } = req.query;

        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
        if (typeof search !== 'string' || typeof skill !== 'string') {
            return res.status(400).json({ message: 'Provide one search or skill value per filter.' });
        }
        const q = search.trim().toLowerCase();
        const cache = await readCache('team', req.user, {
            search: q, department, role, availability, status, skill: skill.trim().toLowerCase(),
            sortBy, sortOrder, page: pageNum, limit: limitNum
        });
        if (cache.data) return res.json(cache.data);

        const query = { organization: new mongoose.Types.ObjectId(orgId) };
        if (status && status !== 'ALL') {
            if (status === 'Active') {
                query.status = { $ne: 'Deactivated' };
            } else if (status === 'Deactivated') {
                query.status = 'Deactivated';
            }
        }
        if (department && department !== 'ALL' && mongoose.Types.ObjectId.isValid(department)) {
            query.department = new mongoose.Types.ObjectId(department);
        }
        if (role && role !== 'ALL') {
            query.role = role;
        }
        if (skill && skill.trim()) {
            query['skills.name'] = { $regex: new RegExp(`^${skill.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
        }

        // Explicit directory fields keep account credentials and OTP settings out of Redis.
        const fields = 'name email role organization status deactivatedAt avatarUrl bio department ' +
            'designation reportingManager joiningDate skills availability weeklyCapacityHours createdAt updatedAt __v';
        const users = await User.find(query, fields)
            .populate({ path: 'department', select: 'name icon color', match: { organization: orgId } })
            .populate({ path: 'designation', select: 'title level', match: { organization: orgId } })
            .populate({ path: 'reportingManager', select: 'name email avatarUrl', match: { organization: orgId } })
            .lean();

        const userIds = users.map((u) => u._id);
        const orgWorkspaces = await Workspace.find({ organization: orgId }, '_id name members owner').lean();
        const workspaceIds = orgWorkspaces.map(ws => ws._id);

        // Aggregate active task counts in one MongoDB query
        const taskAgg = userIds.length
            ? await Task.aggregate([
                { $match: { workspace: { $in: workspaceIds }, assignedTo: { $in: userIds }, status: { $ne: 'Completed' } } },
                { $group: { _id: '$assignedTo', activeCount: { $sum: 1 } } }
            ])
            : [];
        const activeTaskMap = new Map(taskAgg.map((t) => [t._id.toString(), t.activeCount]));

        // Map workspace memberships
        const userWorkspacesMap = new Map();
        for (const ws of orgWorkspaces) {
            const participants = new Set([ws.owner, ...(ws.members || [])].filter(Boolean).map((id) => id.toString()));
            for (const uid of participants) {
                if (!userWorkspacesMap.has(uid)) userWorkspacesMap.set(uid, []);
                userWorkspacesMap.get(uid).push({ _id: ws._id, name: ws.name });
            }
        }

        let enriched = users.map((u) => {
            const effAvail = resolveEffectiveAvailability(u.availability);
            return {
                ...u,
                status: u.status || 'Active',
                joiningDate: u.joiningDate || u.createdAt,
                availability: effAvail,
                activeTaskCount: activeTaskMap.get(u._id.toString()) || 0,
                workspaces: userWorkspacesMap.get(u._id.toString()) || []
            };
        });

        // Search filter (name, email, designation, skills)
        if (q) {
            enriched = enriched.filter((u) => {
                const inName = u.name && u.name.toLowerCase().includes(q);
                const inEmail = u.email && u.email.toLowerCase().includes(q);
                const inDesig = u.designation && u.designation.title && u.designation.title.toLowerCase().includes(q);
                const inSkills = (u.skills || []).some((s) => s.name && s.name.toLowerCase().includes(q));
                return inName || inEmail || inDesig || inSkills;
            });
        }

        // Availability filter
        if (availability && availability !== 'ALL') {
            enriched = enriched.filter((u) => u.availability.status === availability);
        }

        // Sorting
        const dir = sortOrder === 'desc' ? -1 : 1;
        enriched.sort((a, b) => {
            if (sortBy === 'activeTasks') {
                return (a.activeTaskCount - b.activeTaskCount) * dir;
            }
            if (sortBy === 'joiningDate') {
                return (new Date(a.joiningDate) - new Date(b.joiningDate)) * dir;
            }
            return (a.name || '').localeCompare(b.name || '') * dir;
        });

        const total = enriched.length;
        const totalPages = Math.max(1, Math.ceil(total / limitNum));
        const start = (pageNum - 1) * limitNum;
        const paginated = enriched.slice(start, start + limitNum);

        const data = {
            members: paginated,
            total,
            page: pageNum,
            limit: limitNum,
            totalPages
        };
        await writeCache(cache, data);
        return res.json(data);
    } catch (error) {
        console.error('Fetch team members error:', error);
        return res.status(500).json({ message: 'Failed to retrieve team directory.' });
    }
});

// ============================================================================
// 3. SELF-SERVICE PROFILE & AVAILABILITY (MUST BE BEFORE /:id)
// ============================================================================

router.patch('/members/me', authenticate, async (req, res) => {
    try {
        const userId = req.user.id || req.user._id;
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: 'User not found.' });

        const { bio, avatarUrl, skills, availability } = req.body;

        if (bio !== undefined) {
            user.bio = String(bio).trim().slice(0, 280);
        }

        if (avatarUrl !== undefined) {
            const trimmed = String(avatarUrl).trim();
            if (trimmed && !/^https?:\/\/.+/i.test(trimmed)) {
                return res.status(400).json({ message: 'Avatar URL must start with http:// or https://.' });
            }
            user.avatarUrl = trimmed;
        }

        if (Array.isArray(skills)) {
            const seen = new Set();
            const normalized = [];
            for (const item of skills) {
                const rawName = typeof item === 'string' ? item : item?.name;
                if (!rawName || !rawName.trim()) continue;
                const cleanName = rawName.trim().slice(0, 40);
                const key = cleanName.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                const level = VALID_SKILL_LEVELS.includes(item?.level) ? item.level : 'Intermediate';
                normalized.push({ name: cleanName, level });
            }
            user.skills = normalized;
        }

        if (availability && typeof availability === 'object') {
            const status = VALID_AVAILABILITY.includes(availability.status)
                ? availability.status
                : user.availability?.status || 'Available';
            const message = availability.message !== undefined
                ? String(availability.message).trim().slice(0, 120)
                : (user.availability?.message || '');
            let expiresAt = null;
            if (availability.expiresAt) {
                const parsed = new Date(availability.expiresAt);
                if (!Number.isNaN(parsed.getTime()) && parsed > new Date()) {
                    expiresAt = parsed;
                }
            }
            user.availability = {
                status,
                message,
                expiresAt,
                updatedAt: new Date()
            };
        }

        await user.save();
        await invalidateCache(user.organization, 'member');

        const updated = await User.findById(user._id, '-password')
            .populate('department', 'name icon color')
            .populate('designation', 'title level')
            .populate('reportingManager', 'name email avatarUrl')
            .lean();

        return res.json({
            message: 'Profile updated successfully.',
            member: {
                ...updated,
                availability: resolveEffectiveAvailability(updated.availability)
            }
        });
    } catch (error) {
        console.error('Self profile update error:', error);
        return res.status(500).json({ message: 'Failed to update profile.' });
    }
});

// ============================================================================
// 4. INDIVIDUAL EMPLOYEE PROFILE DETAIL
// ============================================================================

router.get('/members/:id', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid member ID.' });
        }

        const member = await User.findOne({ _id: req.params.id, organization: orgId }, '-password')
            .populate('department', 'name icon color description')
            .populate('designation', 'title level')
            .populate('reportingManager', 'name email avatarUrl designation')
            .lean();

        if (!member) {
            return res.status(404).json({ message: 'Employee not found.' });
        }

        const now = new Date();
        const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);

        const [workspaces, tasks, recentActivity] = await Promise.all([
            Workspace.find(
                {
                    organization: orgId,
                    $or: [{ owner: member._id }, { members: member._id }]
                },
                '_id name description owner'
            ).lean(),
            Task.find({ assignedTo: member._id })
                .populate('workspace', 'name')
                .sort({ updatedAt: -1 })
                .lean(),
            TeamActivity.find({
                organization: orgId,
                $or: [{ actor: member._id }, { targetType: 'User', targetId: member._id }],
                ...(req.user.role === 'Admin' ? {} : { visibility: 'all' })
            })
                .populate('actor', 'name email avatarUrl')
                .sort({ createdAt: -1 })
                .limit(20)
                .lean()
        ]);

        const taskSummary = {
            total: tasks.length,
            active: 0,
            toDo: 0,
            inProgress: 0,
            inReview: 0,
            completed: 0,
            overdue: 0
        };

        const monthlyCompleted = new Map();
        for (let i = 5; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            monthlyCompleted.set(key, {
                month: d.toLocaleString('en-US', { month: 'short' }),
                completed: 0
            });
        }

        for (const t of tasks) {
            if (t.status === 'Completed') {
                taskSummary.completed++;
                const doneDate = new Date(t.updatedAt || t.createdAt);
                if (doneDate >= sixMonthsAgo) {
                    const key = `${doneDate.getFullYear()}-${String(doneDate.getMonth() + 1).padStart(2, '0')}`;
                    if (monthlyCompleted.has(key)) {
                        monthlyCompleted.get(key).completed++;
                    }
                }
            } else {
                taskSummary.active++;
                if (t.status === 'To Do') taskSummary.toDo++;
                else if (t.status === 'In Progress') taskSummary.inProgress++;
                else if (t.status === 'In Review') taskSummary.inReview++;

                if (t.dueDate && new Date(t.dueDate) < now) {
                    taskSummary.overdue++;
                }
            }
        }

        // Direct reports (if any)
        const directReports = await User.find(
            { organization: orgId, reportingManager: member._id, status: { $ne: 'Deactivated' } },
            'name email avatarUrl designation'
        )
            .populate('designation', 'title')
            .lean();

        return res.json({
            member: {
                ...member,
                status: member.status || 'Active',
                joiningDate: member.joiningDate || member.createdAt,
                availability: resolveEffectiveAvailability(member.availability)
            },
            workspaces,
            taskSummary,
            completionHistory: Array.from(monthlyCompleted.values()),
            recentTasks: tasks.slice(0, 8),
            recentActivity,
            directReports
        });
    } catch (error) {
        console.error('Member profile error:', error);
        return res.status(500).json({ message: 'Failed to load employee profile.' });
    }
});

// ============================================================================
// 5. ADMIN MEMBER MANAGEMENT (DEPT, DESIGNATION, MANAGER, ROLE, DEACTIVATE)
// ============================================================================

router.patch('/members/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: 'Invalid member ID.' });
        }

        const member = await User.findOne({ _id: req.params.id, organization: orgId });
        if (!member) {
            return res.status(404).json({ message: 'Employee not found in your organization.' });
        }

        const {
            name,
            departmentId,
            designationId,
            reportingManagerId,
            role,
            weeklyCapacityHours,
            status
        } = req.body;

        const actorId = req.user.id || req.user._id;

        if (name !== undefined && name.trim()) {
            member.name = name.trim();
        }

        if (departmentId !== undefined) {
            if (!departmentId) {
                member.department = null;
            } else {
                const dept = await Department.findOne({ _id: departmentId, organization: orgId });
                if (!dept) return res.status(400).json({ message: 'Invalid department for this organization.' });
                if (String(member.department || '') !== String(dept._id)) {
                    member.department = dept._id;
                    await logTeamActivity({
                        organization: orgId,
                        actor: actorId,
                        eventType: 'department_assigned',
                        targetType: 'User',
                        targetId: member._id,
                        targetLabel: member.name,
                        department: dept._id,
                        summary: `Assigned ${member.name} to ${dept.name}`
                    });
                }
            }
        }

        if (designationId !== undefined) {
            if (!designationId) {
                member.designation = null;
            } else {
                const desig = await Designation.findOne({ _id: designationId, organization: orgId });
                if (!desig) return res.status(400).json({ message: 'Invalid designation for this organization.' });
                if (String(member.designation || '') !== String(desig._id)) {
                    member.designation = desig._id;
                    await logTeamActivity({
                        organization: orgId,
                        actor: actorId,
                        eventType: 'designation_updated',
                        targetType: 'User',
                        targetId: member._id,
                        targetLabel: member.name,
                        department: member.department,
                        summary: `Updated ${member.name}'s designation to ${desig.title}`
                    });
                }
            }
        }

        if (reportingManagerId !== undefined) {
            if (!reportingManagerId) {
                member.reportingManager = null;
            } else {
                const mgr = await User.findOne({
                    _id: reportingManagerId,
                    organization: orgId,
                    status: { $ne: 'Deactivated' }
                });
                if (!mgr) {
                    return res.status(400).json({ message: 'Reporting manager must be an active member of your organization.' });
                }
                const hasCycle = await wouldCreateManagerCycle(member._id, mgr._id, orgId);
                if (hasCycle) {
                    return res.status(400).json({ message: 'Invalid reporting manager: circular or self-reporting hierarchy is not allowed.' });
                }
                if (String(member.reportingManager || '') !== String(mgr._id)) {
                    member.reportingManager = mgr._id;
                    await logTeamActivity({
                        organization: orgId,
                        actor: actorId,
                        eventType: 'manager_updated',
                        targetType: 'User',
                        targetId: member._id,
                        targetLabel: member.name,
                        summary: `Set ${mgr.name} as reporting manager for ${member.name}`
                    });
                }
            }
        }

        if (role !== undefined && ['Admin', 'Member'].includes(role)) {
            if (member._id.toString() === actorId.toString() && role !== 'Admin') {
                return res.status(400).json({ message: 'You cannot demote your own administrator account.' });
            }
            if (member.role !== role) {
                member.role = role;
                await logTeamActivity({
                    organization: orgId,
                    actor: actorId,
                    eventType: 'role_updated',
                    targetType: 'User',
                    targetId: member._id,
                    targetLabel: member.name,
                    summary: `Changed ${member.name}'s organization role to ${role}`,
                    visibility: 'admin'
                });
            }
        }

        if (weeklyCapacityHours !== undefined && weeklyCapacityHours !== null && weeklyCapacityHours !== '') {
            const cap = Number(weeklyCapacityHours);
            if (Number.isNaN(cap) || cap < 1 || cap > 168) {
                return res.status(400).json({ message: 'Weekly capacity must be between 1 and 168 hours.' });
            }
            member.weeklyCapacityHours = cap;
        }

        if (status !== undefined && ['Active', 'Deactivated'].includes(status)) {
            if (member._id.toString() === actorId.toString() && status === 'Deactivated') {
                return res.status(400).json({ message: 'You cannot deactivate your own account.' });
            }
            if (member.status !== status) {
                member.status = status;
                member.deactivatedAt = status === 'Deactivated' ? new Date() : null;
                await logTeamActivity({
                    organization: orgId,
                    actor: actorId,
                    eventType: status === 'Deactivated' ? 'member_deactivated' : 'member_reactivated',
                    targetType: 'User',
                    targetId: member._id,
                    targetLabel: member.name,
                    summary: status === 'Deactivated'
                        ? `Deactivated ${member.name}'s account`
                        : `Reactivated ${member.name}'s account`,
                    visibility: 'admin'
                });
            }
        }

        await member.save();
        await invalidateCache(orgId, 'member');

        const updated = await User.findById(member._id, '-password')
            .populate('department', 'name icon color')
            .populate('designation', 'title level')
            .populate('reportingManager', 'name email avatarUrl')
            .lean();

        return res.json({
            message: 'Employee details updated.',
            member: {
                ...updated,
                availability: resolveEffectiveAvailability(updated.availability)
            }
        });
    } catch (error) {
        console.error('Admin update member error:', error);
        return res.status(500).json({ message: 'Failed to update employee details.' });
    }
});

router.delete('/members/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const actorId = req.user.id || req.user._id;
        if (req.params.id === actorId.toString()) {
            return res.status(400).json({ message: 'You cannot remove your own administrator account.' });
        }

        const member = await User.findOne({ _id: req.params.id, organization: orgId });
        if (!member) {
            return res.status(404).json({ message: 'Employee not found.' });
        }

        // Preserve historical task/activity integrity: deactivate if records exist
        const hasHistory = (await Task.exists({ $or: [{ assignedTo: member._id }, { createdBy: member._id }] }))
            || (await TeamActivity.exists({ actor: member._id }));

        if (hasHistory && req.query.force !== 'true') {
            member.status = 'Deactivated';
            member.deactivatedAt = new Date();
            await member.save();
            await invalidateCache(orgId, 'member');
            await logTeamActivity({
                organization: orgId,
                actor: actorId,
                eventType: 'member_deactivated',
                targetType: 'User',
                targetId: member._id,
                targetLabel: member.name,
                summary: `Deactivated ${member.name} (historical records preserved)`,
                visibility: 'admin'
            });
            return res.json({
                action: 'deactivated',
                message: `${member.name} has historical tasks or activity and was deactivated to preserve records.`
            });
        }

        // Remove from workspaces, departments, reportingManager references, and organization
        await Promise.all([
            Workspace.updateMany({ organization: orgId }, { $pull: { members: member._id } }),
            Department.updateMany({ organization: orgId, manager: member._id }, { $set: { manager: null } }),
            User.updateMany({ organization: orgId, reportingManager: member._id }, { $set: { reportingManager: null } }),
            Organization.updateOne({ _id: orgId }, { $pull: { members: { user: member._id } } })
        ]);

        await User.deleteOne({ _id: member._id });
        await invalidateCache(orgId, 'member');

        return res.json({
            action: 'removed',
            message: `${member.name} has been removed from the organization.`
        });
    } catch (error) {
        console.error('Remove member error:', error);
        return res.status(500).json({ message: 'Failed to remove employee.' });
    }
});

// ============================================================================
// 6. ORGANIZATIONAL HIERARCHY
// ============================================================================

router.get('/hierarchy', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ organization: null, departments: [], unassigned: [] });

        const [organization, departments, users] = await Promise.all([
            Organization.findById(orgId, 'orgName orgId owner').populate('owner', 'name email avatarUrl').lean(),
            Department.find({ organization: orgId, archived: false })
                .populate('manager', 'name email avatarUrl designation')
                .sort({ name: 1 })
                .lean(),
            User.find({ organization: orgId, status: { $ne: 'Deactivated' } }, 'name email role avatarUrl department designation reportingManager')
                .populate('designation', 'title level')
                .sort({ name: 1 })
                .lean()
        ]);

        const deptGroups = departments.map((dept) => {
            const deptUsers = users.filter((u) => u.department && u.department.toString() === dept._id.toString());
            const managerId = dept.manager?._id?.toString();
            const teamLeads = deptUsers.filter(
                (u) => u._id.toString() !== managerId && /lead|manager/i.test(u.designation?.title || '')
            );
            const leadIds = new Set(teamLeads.map((l) => l._id.toString()));
            const members = deptUsers.filter((u) => u._id.toString() !== managerId && !leadIds.has(u._id.toString()));

            return {
                _id: dept._id,
                name: dept.name,
                color: dept.color,
                icon: dept.icon,
                manager: dept.manager || null,
                teamLeads,
                members
            };
        });

        const unassigned = users.filter((u) => !u.department);

        return res.json({
            organization,
            departments: deptGroups,
            unassigned
        });
    } catch (error) {
        console.error('Hierarchy error:', error);
        return res.status(500).json({ message: 'Failed to load organizational hierarchy.' });
    }
});

// ============================================================================
// 7. WORKLOAD DISTRIBUTION (ADMIN ONLY)
// ============================================================================

router.get('/workload', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ workload: [] });

        const {
            department = '',
            workspace = '',
            employee = '',
            priority = '',
            availability = '',
            sortBy = 'activeTasks',
            sortOrder = 'desc'
        } = req.query;

        const cache = await readCache('analytics', req.user, {
            view: 'workload', department, workspace, employee, priority, availability, sortBy, sortOrder
        });
        if (cache.data) return res.json(cache.data);

        const userFilter = { organization: new mongoose.Types.ObjectId(orgId), status: { $ne: 'Deactivated' } };
        if (department && department !== 'ALL' && mongoose.Types.ObjectId.isValid(department)) {
            userFilter.department = new mongoose.Types.ObjectId(department);
        }
        if (employee && employee !== 'ALL' && mongoose.Types.ObjectId.isValid(employee)) {
            userFilter._id = new mongoose.Types.ObjectId(employee);
        }

        const users = await User.find(userFilter, 'name email role avatarUrl department designation availability weeklyCapacityHours')
            .populate({ path: 'department', select: 'name color', match: { organization: orgId } })
            .populate({ path: 'designation', select: 'title', match: { organization: orgId } })
            .lean();

        const userIds = users.map((u) => u._id);
        const orgWorkspaces = await Workspace.find({ organization: orgId }, '_id name members owner').lean();

        let allowedWorkspaceIds = orgWorkspaces.map((w) => w._id);
        if (workspace && workspace !== 'ALL' && mongoose.Types.ObjectId.isValid(workspace)) {
            allowedWorkspaceIds = allowedWorkspaceIds.filter(id => id.equals(workspace));
        }

        const taskMatch = {
            assignedTo: { $in: userIds },
            workspace: { $in: allowedWorkspaceIds },
            status: { $ne: 'Completed' }
        };
        if (priority && priority !== 'ALL') {
            taskMatch.priority = priority;
        }

        const now = new Date();
        const taskAgg = userIds.length
            ? await Task.aggregate([
                { $match: taskMatch },
                {
                    $group: {
                        _id: '$assignedTo',
                        totalActive: { $sum: 1 },
                        toDo: { $sum: { $cond: [{ $eq: ['$status', 'To Do'] }, 1, 0] } },
                        inProgress: { $sum: { $cond: [{ $eq: ['$status', 'In Progress'] }, 1, 0] } },
                        inReview: { $sum: { $cond: [{ $eq: ['$status', 'In Review'] }, 1, 0] } },
                        highPriority: { $sum: { $cond: [{ $eq: ['$priority', 'High'] }, 1, 0] } },
                        overdue: {
                            $sum: {
                                $cond: [
                                    { $and: [{ $ne: ['$dueDate', null] }, { $lt: ['$dueDate', now] }] },
                                    1,
                                    0
                                ]
                            }
                        },
                        estimatedHours: { $sum: { $ifNull: ['$estimatedHours', 0] } }
                    }
                }
            ])
            : [];

        const statsMap = new Map(taskAgg.map((t) => [t._id.toString(), t]));

        const userWorkspacesMap = new Map();
        for (const ws of orgWorkspaces) {
            const participants = new Set([ws.owner, ...(ws.members || [])].filter(Boolean).map((id) => id.toString()));
            for (const uid of participants) {
                if (!userWorkspacesMap.has(uid)) userWorkspacesMap.set(uid, []);
                userWorkspacesMap.get(uid).push({ _id: ws._id, name: ws.name });
            }
        }

        let workload = users.map((u) => {
            const uid = u._id.toString();
            const effAvail = resolveEffectiveAvailability(u.availability);
            const s = statsMap.get(uid) || {
                totalActive: 0,
                toDo: 0,
                inProgress: 0,
                inReview: 0,
                highPriority: 0,
                overdue: 0,
                estimatedHours: 0
            };
            const capacityHours = u.weeklyCapacityHours || 40;
            const utilizationPct = s.estimatedHours > 0 ? Math.round((s.estimatedHours / capacityHours) * 100) : null;

            return {
                _id: u._id,
                name: u.name,
                email: u.email,
                avatarUrl: u.avatarUrl,
                department: u.department,
                designation: u.designation,
                availability: effAvail,
                workspaces: userWorkspacesMap.get(uid) || [],
                weeklyCapacityHours: capacityHours,
                utilizationPct,
                ...s
            };
        });

        if (availability && availability !== 'ALL') {
            workload = workload.filter((w) => w.availability.status === availability);
        }

        const dir = sortOrder === 'asc' ? 1 : -1;
        workload.sort((a, b) => {
            if (sortBy === 'estimatedHours') {
                return (a.estimatedHours - b.estimatedHours) * dir;
            }
            return (a.totalActive - b.totalActive) * dir;
        });

        await writeCache(cache, { workload });
        return res.json({ workload });
    } catch (error) {
        console.error('Workload aggregation error:', error);
        return res.status(500).json({ message: 'Failed to calculate team workload.' });
    }
});

// ============================================================================
// 8. ORGANIZATION-SCOPED SKILLS AUTOCOMPLETE
// ============================================================================

router.get('/skills', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ skills: [] });

        const rows = await User.aggregate([
            { $match: { organization: new mongoose.Types.ObjectId(orgId), status: { $ne: 'Deactivated' } } },
            { $unwind: '$skills' },
            {
                $group: {
                    _id: { $toLower: '$skills.name' },
                    name: { $first: '$skills.name' },
                    count: { $sum: 1 }
                }
            },
            { $sort: { count: -1, name: 1 } }
        ]);

        return res.json({ skills: rows.map((r) => ({ name: r.name, count: r.count })) });
    } catch (error) {
        console.error('Skills list error:', error);
        return res.status(500).json({ message: 'Failed to load skills.' });
    }
});

// ============================================================================
// 9. TEAM ACTIVITY TIMELINE
// ============================================================================

router.get('/activity', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ activities: [], total: 0, page: 1, totalPages: 1 });

        const {
            employee = '',
            eventType = '',
            department = '',
            workspace = '',
            from = '',
            to = '',
            page = '1',
            limit = '25'
        } = req.query;

        const query = { organization: new mongoose.Types.ObjectId(orgId) };
        if (req.user.role !== 'Admin') {
            query.visibility = 'all';
        }
        if (employee && employee !== 'ALL' && mongoose.Types.ObjectId.isValid(employee)) {
            query.$or = [
                { actor: new mongoose.Types.ObjectId(employee) },
                { targetType: 'User', targetId: new mongoose.Types.ObjectId(employee) }
            ];
        }
        if (eventType && eventType !== 'ALL') {
            query.eventType = eventType;
        }
        if (department && department !== 'ALL' && mongoose.Types.ObjectId.isValid(department)) {
            query.department = new mongoose.Types.ObjectId(department);
        }
        if (workspace && workspace !== 'ALL' && mongoose.Types.ObjectId.isValid(workspace)) {
            query.workspace = new mongoose.Types.ObjectId(workspace);
        }
        if (from || to) {
            query.createdAt = {};
            if (from) query.createdAt.$gte = new Date(from);
            if (to) {
                const end = new Date(to);
                end.setHours(23, 59, 59, 999);
                query.createdAt.$lte = end;
            }
        }

        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

        const [activities, total] = await Promise.all([
            TeamActivity.find(query)
                .populate('actor', 'name email avatarUrl role')
                .populate('department', 'name color')
                .populate('workspace', 'name')
                .sort({ createdAt: -1 })
                .skip((pageNum - 1) * limitNum)
                .limit(limitNum)
                .lean(),
            TeamActivity.countDocuments(query)
        ]);

        return res.json({
            activities,
            total,
            page: pageNum,
            totalPages: Math.max(1, Math.ceil(total / limitNum))
        });
    } catch (error) {
        console.error('Activity timeline error:', error);
        return res.status(500).json({ message: 'Failed to load activity timeline.' });
    }
});

module.exports = router;
