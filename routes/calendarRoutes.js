const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const CalendarEvent = require('../models/CalendarEvent');
const EmployeeWorkingHours = require('../models/EmployeeWorkingHours');
const EventReminder = require('../models/EventReminder');
const Task = require('../models/Task');
const Workspace = require('../models/Workspace');
const Department = require('../models/Department');
const User = require('../models/User');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { expandEventOccurrences } = require('../services/calendarRecurrence.service');
const { detectConflicts, findOptimalMeetingSlots } = require('../services/scheduling.service');
const { syncEventReminders, getDueInAppReminders } = require('../services/reminder.service');
const { sendMail } = require('../services/mailer.service');
const { DateTime } = require('luxon');
const OrganizationHoliday = require('../models/OrganizationHoliday');
const {
    getCountries,
    getRegions,
    getOrganizationHolidayConfig,
    updateOrganizationHolidayConfig,
    getHolidaysForRange,
    getNonWorkingHolidayMap,
    checkDateHolidayStatus
} = require('../services/holiday.service');

const calendarWriteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    message: { message: 'Too many calendar requests. Please slow down.' }
});

function getOrgId(req) {
    return req.user.organizationId || null;
}

function getUserId(req) {
    return (req.user.id || req.user._id).toString();
}

function isValidHttpUrl(val) {
    if (!val) return true;
    return /^https?:\/\/[^\s$.?#].[^\s]*$/i.test(String(val).trim());
}

async function notifyAttendeesByEmail(eventDoc, actionLabel) {
    if (!process.env.SMTP_HOST) return;
    try {
        const ids = (eventDoc.attendees || []).map((a) => a.user);
        if (!ids.length) return;
        const users = await User.find({ _id: { $in: ids } }, 'email name').lean();
        const startStr = new Date(eventDoc.startTime).toUTCString();
        for (const u of users) {
            if (!u.email) continue;
            await sendMail({
                to: u.email,
                subject: `[Nexus Calendar] ${actionLabel}: ${eventDoc.title}`,
                text: `Event: ${eventDoc.title}\nWhen: ${startStr} (${eventDoc.timezone || 'UTC'})\n${eventDoc.location ? `Location: ${eventDoc.location}\n` : ''}${eventDoc.meetingLink ? `Link: ${eventDoc.meetingLink}\n` : ''}`
            }).catch(() => {});
        }
    } catch {
        // Non-blocking notification
    }
}

// ============================================================================
// 1. FETCH EVENTS + TASK DEADLINES WITHIN DATE RANGE
// ============================================================================

router.get('/events', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ events: [] });

        const userId = getUserId(req);
        const isAdmin = req.user.role === 'Admin';
        const {
            start,
            end,
            scope = 'all',
            workspaceId = '',
            departmentId = '',
            category = '',
            attendeeId = '',
            ownership = 'all',
            rsvp = 'all',
            includeTasks = 'true',
            search = ''
        } = req.query;

        const rangeStart = start ? new Date(start) : new Date(Date.now() - 35 * 24 * 3600 * 1000);
        const rangeEnd = end ? new Date(end) : new Date(Date.now() + 45 * 24 * 3600 * 1000);

        if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())) {
            return res.status(400).json({ message: 'Invalid date range.' });
        }

        const [caller, workspaces] = await Promise.all([
            User.findById(userId, 'department').lean(),
            Workspace.find(
                isAdmin ? { organization: orgId } : { organization: orgId, $or: [{ owner: userId }, { members: userId }] },
                '_id name'
            ).lean()
        ]);

        const authorizedWsIds = workspaces.map((w) => w._id);
        const authorizedWsSet = new Set(authorizedWsIds.map((id) => id.toString()));
        const callerDeptId = caller?.department ? caller.department.toString() : null;

        // Enforce workspace/department authorization when explicitly filtered
        if (workspaceId && workspaceId !== 'ALL') {
            if (!mongoose.Types.ObjectId.isValid(workspaceId) || !authorizedWsSet.has(workspaceId)) {
                return res.json({ events: [] });
            }
        }
        if (departmentId && departmentId !== 'ALL') {
            if (!mongoose.Types.ObjectId.isValid(departmentId) || (!isAdmin && callerDeptId !== departmentId)) {
                return res.json({ events: [] });
            }
        }

        // Build MongoDB date-range + authorization filter
        const query = {
            organization: new mongoose.Types.ObjectId(orgId),
            status: 'Scheduled',
            $or: [
                { rruleString: null, startTime: { $lt: rangeEnd }, endTime: { $gt: rangeStart } },
                { rruleString: { $ne: null }, startTime: { $lt: rangeEnd } }
            ]
        };

        if (category && category !== 'ALL') {
            query.category = category;
        }
        if (workspaceId && workspaceId !== 'ALL' && mongoose.Types.ObjectId.isValid(workspaceId)) {
            query.workspace = new mongoose.Types.ObjectId(workspaceId);
        }
        if (departmentId && departmentId !== 'ALL' && mongoose.Types.ObjectId.isValid(departmentId)) {
            query.department = new mongoose.Types.ObjectId(departmentId);
        }

        const rawEvents = await CalendarEvent.find(query)
            .populate('organizer', 'name email avatarUrl')
            .populate('attendees.user', 'name email avatarUrl')
            .populate('workspace', 'name')
            .populate('department', 'name color')
            .lean();

        const q = search.trim().toLowerCase();
        const expandedResults = [];
        const seenOccurrenceIds = new Set();

        for (const ev of rawEvents) {
            const orgStr = ev.organizer?._id?.toString() || ev.organizer?.toString();
            const isOrganizer = orgStr === userId;
            const myAttendee = (ev.attendees || []).find((a) => (a.user?._id || a.user).toString() === userId);
            const isAttendee = Boolean(myAttendee);

            // Strict visibility & scope authorization
            if (ev.visibility === 'private' && !isOrganizer && !isAttendee) continue;

            if (ev.scope === 'personal' && !isOrganizer && !isAttendee) continue;
            if (ev.scope === 'workspace') {
                const wsId = ev.workspace?._id?.toString() || ev.workspace?.toString();
                if (!isAdmin && !isOrganizer && !isAttendee && (!wsId || !authorizedWsSet.has(wsId))) continue;
            }
            if (ev.scope === 'department') {
                const dId = ev.department?._id?.toString() || ev.department?.toString();
                if (!isAdmin && !isOrganizer && !isAttendee && (!callerDeptId || dId !== callerDeptId)) continue;
            }

            // Scope-specific filtering
            if (scope === 'personal') {
                const isApplicableOrg = ev.scope === 'organization' && ev.visibility !== 'private';
                if (!isOrganizer && !isAttendee && !isApplicableOrg) continue;
            } else if (scope === 'workspace') {
                const hasWs = Boolean(ev.workspace?._id || ev.workspace);
                if (ev.scope !== 'workspace' && !hasWs) continue;
            } else if (scope === 'department') {
                const hasDept = Boolean(ev.department?._id || ev.department);
                if (ev.scope !== 'department' && !hasDept) continue;
            } else if (scope === 'organization') {
                if (ev.scope !== 'organization' || ev.visibility === 'private') continue;
            }

            if (ownership === 'mine' && !isOrganizer) continue;
            if (ownership === 'invited' && (isOrganizer || !isAttendee)) continue;

            if (rsvp !== 'all' && (!myAttendee || myAttendee.rsvp !== rsvp)) continue;

            if (attendeeId && attendeeId !== 'ALL') {
                const hasAtt = orgStr === attendeeId ||
                    (ev.attendees || []).some((a) => (a.user?._id || a.user).toString() === attendeeId);
                if (!hasAtt) continue;
            }

            const occurrences = expandEventOccurrences(ev, rangeStart, rangeEnd);
            for (const occ of occurrences) {
                if (seenOccurrenceIds.has(occ.occurrenceId)) continue;
                seenOccurrenceIds.add(occ.occurrenceId);
                if (q) {
                    const matchTitle = (occ.title || '').toLowerCase().includes(q);
                    const matchDesc = (occ.description || '').toLowerCase().includes(q);
                    const matchLoc = (occ.location || '').toLowerCase().includes(q);
                    if (!matchTitle && !matchDesc && !matchLoc) continue;
                }
                expandedResults.push({
                    ...occ,
                    sourceType: 'event',
                    myRsvp: myAttendee ? myAttendee.rsvp : (isOrganizer ? 'Accepted' : null),
                    canEdit: isAdmin
                });
            }
        }

        // My Calendar: include user's own scheduled leave periods (unavailability)
        if ((scope === 'all' || scope === 'personal') && (category === '' || category === 'ALL' || category === 'Personal Event')) {
            const wh = await EmployeeWorkingHours.findOne({ organization: orgId, user: userId }, 'leavePeriods timezone').lean();
            for (const lp of (wh?.leavePeriods || [])) {
                const ls = new Date(lp.startDate);
                const le = new Date(lp.endDate);
                if (ls < rangeEnd && le > rangeStart) {
                    const title = lp.reason ? `Leave: ${lp.reason}` : 'Scheduled Leave';
                    if (q && !title.toLowerCase().includes(q)) continue;
                    expandedResults.push({
                        _id: lp._id,
                        occurrenceId: `leave::${lp._id}`,
                        sourceType: 'leave',
                        title,
                        description: 'Scheduled personal unavailability',
                        category: 'Personal Event',
                        scope: 'personal',
                        startTime: ls,
                        endTime: le,
                        allDay: true,
                        allDayStartDate: ls.toISOString().slice(0, 10),
                        allDayEndDate: le.toISOString().slice(0, 10),
                        canEdit: false
                    });
                }
            }
        }

        // Integrate Task Deadlines directly from Task collection (Single Source of Truth)
        // Organization and Department calendars exclude individual task deadlines.
        const shouldIncludeTasks = includeTasks !== 'false' &&
            (category === '' || category === 'ALL' || category === 'Task Deadline') &&
            (scope === 'all' || scope === 'personal' || scope === 'workspace');

        if (shouldIncludeTasks && authorizedWsIds.length > 0) {
            const taskFilter = {
                workspace: workspaceId && workspaceId !== 'ALL' && authorizedWsSet.has(workspaceId)
                    ? new mongoose.Types.ObjectId(workspaceId)
                    : { $in: authorizedWsIds },
                dueDate: { $ne: null, $gte: rangeStart, $lt: rangeEnd }
            };
            if (scope === 'personal' || ownership === 'mine') {
                taskFilter.assignedTo = new mongoose.Types.ObjectId(userId);
            } else if (attendeeId && attendeeId !== 'ALL' && mongoose.Types.ObjectId.isValid(attendeeId)) {
                taskFilter.assignedTo = new mongoose.Types.ObjectId(attendeeId);
            }

            const [tasks, holInfo] = await Promise.all([
                Task.find(taskFilter)
                    .populate('assignedTo', 'name email avatarUrl')
                    .populate('workspace', 'name owner')
                    .lean(),
                getNonWorkingHolidayMap({ organizationId: orgId, rangeStart, rangeEnd })
            ]);
            const orgTz = holInfo?.settings?.timezone || 'UTC';
            const nwMap = holInfo?.map || new Map();

            for (const t of tasks) {
                if (q && !(t.title || '').toLowerCase().includes(q)) continue;
                const occId = `task::${t._id}`;
                if (seenOccurrenceIds.has(occId)) continue;
                seenOccurrenceIds.add(occId);
                const due = new Date(t.dueDate);
                const endDue = new Date(due.getTime() + 60 * 60 * 1000);
                const isWsOwner = t.workspace?.owner && t.workspace.owner.toString() === userId;
                const dueDateStr = DateTime.fromJSDate(due, { zone: orgTz }).toISODate();
                const holsOnDue = nwMap.get(dueDateStr) || [];
                expandedResults.push({
                    _id: t._id,
                    occurrenceId: occId,
                    sourceType: 'task',
                    title: t.title,
                    description: t.description || '',
                    category: 'Task Deadline',
                    startTime: due,
                    endTime: endDue,
                    allDay: true,
                    allDayStartDate: due.toISOString().slice(0, 10),
                    allDayEndDate: new Date(due.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10),
                    taskStatus: t.status,
                    taskPriority: t.priority,
                    assignedTo: t.assignedTo || null,
                    workspace: t.workspace ? { _id: t.workspace._id, name: t.workspace.name } : null,
                    holidayWarning: holsOnDue.length
                        ? { title: holsOnDue[0].title, date: holsOnDue[0].date, holidayType: holsOnDue[0].holidayType }
                        : null,
                    canEdit: isAdmin || isWsOwner
                });
            }
        }

        expandedResults.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
        return res.json({ events: expandedResults });
    } catch (error) {
        console.error('Calendar fetch events error:', error);
        return res.status(500).json({ message: 'Failed to load calendar events.' });
    }
});

// ============================================================================
// 2. CREATE EVENT
// ============================================================================

router.post('/events', authenticate, authorizeRoles('Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const userId = getUserId(req);
        const isAdmin = req.user.role === 'Admin';
        const {
            title,
            description = '',
            category = 'Meeting',
            startTime,
            endTime,
            timezone = 'UTC',
            allDay = false,
            allDayStartDate = null,
            allDayEndDate = null,
            scope = 'personal',
            visibility = 'workspace',
            workspaceId = null,
            departmentId = null,
            attendeeIds = [],
            location = '',
            meetingLink = '',
            rruleString = null,
            reminders = [{ minutesBefore: 15 }],
            confirmConflict = false
        } = req.body;

        if (!title || !title.trim()) {
            return res.status(400).json({ message: 'Event title is required.' });
        }
        if (!startTime || !endTime) {
            return res.status(400).json({ message: 'Start and end date/time are required.' });
        }
        const startDt = new Date(startTime);
        const endDt = new Date(endTime);
        if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt <= startDt) {
            return res.status(400).json({ message: 'End time must be after start time.' });
        }
        if (!isValidHttpUrl(meetingLink)) {
            return res.status(400).json({ message: 'Meeting link must be a valid http(s) URL.' });
        }

        // Enforce scope RBAC
        if ((scope === 'organization' || scope === 'department') && !isAdmin) {
            return res.status(403).json({ message: 'Only administrators can create organization or department events.' });
        }
        if (scope === 'workspace' && !workspaceId) {
            return res.status(400).json({ message: 'Please select a workspace for workspace-scoped events.' });
        }
        if (scope === 'department' && !departmentId) {
            return res.status(400).json({ message: 'Please select a department for department-scoped events.' });
        }

        let validWorkspace = null;
        if (workspaceId) {
            const ws = await Workspace.findOne({ _id: workspaceId, organization: orgId });
            if (!ws) return res.status(404).json({ message: 'Workspace not found.' });
            const isMember = ws.owner.toString() === userId || ws.members.some((m) => m.toString() === userId);
            if (!isAdmin && !isMember) {
                return res.status(403).json({ message: 'You are not a member of this workspace.' });
            }
            validWorkspace = ws._id;
        }

        let validDept = null;
        if (departmentId) {
            const dept = await Department.findOne({ _id: departmentId, organization: orgId });
            if (!dept) return res.status(404).json({ message: 'Department not found.' });
            validDept = dept._id;
        }

        // Validate attendees belong to same organization
        const uniqueAttIds = Array.from(new Set((Array.isArray(attendeeIds) ? attendeeIds : []).map(String)))
            .filter((id) => mongoose.Types.ObjectId.isValid(id) && id !== userId);

        let attendees = [];
        if (uniqueAttIds.length) {
            const validUsers = await User.find(
                { _id: { $in: uniqueAttIds }, organization: orgId, status: { $ne: 'Deactivated' } },
                '_id'
            ).lean();
            attendees = validUsers.map((u) => ({ user: u._id, rsvp: 'Pending' }));
        }

        // Backend conflict detection
        const usersToCheck = [userId, ...attendees.map((a) => a.user.toString())];
        const conflictCheck = await detectConflicts({
            organizationId: orgId,
            userIds: usersToCheck,
            startTime: startDt,
            endTime: endDt
        });

        if ((conflictCheck.hasHardConflicts || conflictCheck.hasHolidayWarning) && !confirmConflict) {
            return res.status(409).json({
                conflictWarning: true,
                message: conflictCheck.hasHolidayWarning && !conflictCheck.hasHardConflicts
                    ? 'Selected date falls on an organization non-working holiday.'
                    : 'Scheduling conflict detected with existing events or leave.',
                conflicts: conflictCheck.conflicts
            });
        }

        const eventDoc = await CalendarEvent.create({
            organization: orgId,
            organizer: userId,
            title: title.trim(),
            description: String(description).trim(),
            category,
            startTime: startDt,
            endTime: endDt,
            timezone: timezone || 'UTC',
            allDay: Boolean(allDay),
            allDayStartDate: allDay ? allDayStartDate : null,
            allDayEndDate: allDay ? allDayEndDate : null,
            scope,
            visibility,
            workspace: validWorkspace,
            department: validDept,
            attendees,
            location: String(location).trim(),
            meetingLink: String(meetingLink).trim(),
            rruleString: rruleString ? String(rruleString).trim() : null,
            reminders: Array.isArray(reminders) ? reminders : [{ minutesBefore: 15 }]
        });

        await syncEventReminders(eventDoc);
        notifyAttendeesByEmail(eventDoc, 'New Invitation');

        const populated = await CalendarEvent.findById(eventDoc._id)
            .populate('organizer', 'name email avatarUrl')
            .populate('attendees.user', 'name email avatarUrl')
            .populate('workspace', 'name')
            .populate('department', 'name color')
            .lean();

        return res.status(201).json({
            message: 'Event created successfully.',
            event: populated,
            warnings: conflictCheck.conflicts
        });
    } catch (error) {
        console.error('Create calendar event error:', error);
        return res.status(500).json({ message: 'Failed to create event.' });
    }
});

// ============================================================================
// 3. UPDATE / RESCHEDULE EVENT (SINGLE OCCURRENCE OR SERIES)
// ============================================================================

router.patch('/events/:id', authenticate, authorizeRoles('Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const isAdmin = req.user.role === 'Admin';

        const eventDoc = await CalendarEvent.findOne({ _id: req.params.id, organization: orgId });
        if (!eventDoc) return res.status(404).json({ message: 'Event not found.' });

        if (eventDoc.organizer.toString() !== userId && !isAdmin) {
            return res.status(403).json({ message: 'Only the organizer or an administrator can modify this event.' });
        }

        const {
            editMode = 'series', // 'single' | 'series'
            occurrenceDate = null,
            title,
            description,
            category,
            startTime,
            endTime,
            timezone,
            allDay,
            location,
            meetingLink,
            rruleString,
            attendeeIds,
            reminders,
            confirmConflict = false
        } = req.body;

        if (meetingLink !== undefined && !isValidHttpUrl(meetingLink)) {
            return res.status(400).json({ message: 'Meeting link must be a valid http(s) URL.' });
        }

        if (editMode === 'single' && eventDoc.rruleString && occurrenceDate) {
            const nextStart = startTime ? new Date(startTime) : eventDoc.startTime;
            const nextEnd = endTime ? new Date(endTime) : eventDoc.endTime;
            if (nextEnd <= nextStart) {
                return res.status(400).json({ message: 'End time must be after start time.' });
            }

            const idx = eventDoc.exceptions.findIndex((ex) => ex.occurrenceDate === occurrenceDate);
            const exPayload = {
                occurrenceDate,
                status: 'modified',
                title: title !== undefined ? String(title).trim() : eventDoc.title,
                description: description !== undefined ? String(description).trim() : eventDoc.description,
                startTime: nextStart,
                endTime: nextEnd,
                location: location !== undefined ? String(location).trim() : eventDoc.location,
                meetingLink: meetingLink !== undefined ? String(meetingLink).trim() : eventDoc.meetingLink
            };
            if (idx >= 0) eventDoc.exceptions[idx] = exPayload;
            else eventDoc.exceptions.push(exPayload);

            await eventDoc.save();
            return res.json({ message: 'Occurrence updated.', event: eventDoc });
        }

        // Series / standalone edit
        const nextStart = startTime ? new Date(startTime) : eventDoc.startTime;
        const nextEnd = endTime ? new Date(endTime) : eventDoc.endTime;
        if (nextEnd <= nextStart) {
            return res.status(400).json({ message: 'End time must be after start time.' });
        }

        if (startTime || endTime) {
            const usersToCheck = [
                eventDoc.organizer.toString(),
                ...(eventDoc.attendees || []).filter((a) => a.rsvp !== 'Declined').map((a) => a.user.toString())
            ];
            const conflictCheck = await detectConflicts({
                organizationId: orgId,
                userIds: usersToCheck,
                startTime: nextStart,
                endTime: nextEnd,
                excludeEventId: eventDoc._id
            });
            if ((conflictCheck.hasHardConflicts || conflictCheck.hasHolidayWarning) && !confirmConflict) {
                return res.status(409).json({
                    conflictWarning: true,
                    message: conflictCheck.hasHolidayWarning && !conflictCheck.hasHardConflicts
                        ? 'Rescheduling falls on an organization non-working holiday.'
                        : 'Rescheduling creates a scheduling conflict.',
                    conflicts: conflictCheck.conflicts
                });
            }
        }

        if (title !== undefined && title.trim()) eventDoc.title = title.trim();
        if (description !== undefined) eventDoc.description = String(description).trim();
        if (category !== undefined) eventDoc.category = category;
        eventDoc.startTime = nextStart;
        eventDoc.endTime = nextEnd;
        if (timezone !== undefined) eventDoc.timezone = timezone;
        if (allDay !== undefined) eventDoc.allDay = Boolean(allDay);
        if (location !== undefined) eventDoc.location = String(location).trim();
        if (meetingLink !== undefined) eventDoc.meetingLink = String(meetingLink).trim();
        if (rruleString !== undefined) eventDoc.rruleString = rruleString || null;
        if (Array.isArray(reminders)) eventDoc.reminders = reminders;

        if (Array.isArray(attendeeIds)) {
            const validUsers = await User.find(
                { _id: { $in: attendeeIds.filter((id) => mongoose.Types.ObjectId.isValid(id)) }, organization: orgId, status: { $ne: 'Deactivated' } },
                '_id'
            ).lean();
            const existingMap = new Map((eventDoc.attendees || []).map((a) => [a.user.toString(), a]));
            eventDoc.attendees = validUsers
                .filter((u) => u._id.toString() !== eventDoc.organizer.toString())
                .map((u) => existingMap.get(u._id.toString()) || { user: u._id, rsvp: 'Pending' });
        }

        await eventDoc.save();
        await syncEventReminders(eventDoc);
        notifyAttendeesByEmail(eventDoc, 'Event Updated');

        return res.json({ message: 'Event updated successfully.', event: eventDoc });
    } catch (error) {
        console.error('Update event error:', error);
        return res.status(500).json({ message: 'Failed to update event.' });
    }
});

// ============================================================================
// 4. CANCEL / DELETE EVENT (SINGLE OCCURRENCE OR SERIES)
// ============================================================================

router.delete('/events/:id', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const isAdmin = req.user.role === 'Admin';
        const { editMode = 'series', occurrenceDate = null } = req.query;

        const eventDoc = await CalendarEvent.findOne({ _id: req.params.id, organization: orgId });
        if (!eventDoc) return res.status(404).json({ message: 'Event not found.' });

        if (eventDoc.organizer.toString() !== userId && !isAdmin) {
            return res.status(403).json({ message: 'Only the organizer or an administrator can cancel this event.' });
        }

        if (editMode === 'single' && eventDoc.rruleString && occurrenceDate) {
            const idx = eventDoc.exceptions.findIndex((ex) => ex.occurrenceDate === occurrenceDate);
            const cancelEx = { occurrenceDate, status: 'cancelled' };
            if (idx >= 0) eventDoc.exceptions[idx] = cancelEx;
            else eventDoc.exceptions.push(cancelEx);
            await eventDoc.save();
            return res.json({ message: 'Occurrence cancelled.' });
        }

        eventDoc.status = 'Cancelled';
        eventDoc.cancelledAt = new Date();
        await eventDoc.save();
        await syncEventReminders(eventDoc);
        notifyAttendeesByEmail(eventDoc, 'Event Cancelled');

        return res.json({ message: 'Event cancelled.' });
    } catch (error) {
        console.error('Delete/cancel event error:', error);
        return res.status(500).json({ message: 'Failed to cancel event.' });
    }
});

// ============================================================================
// 5. RSVP RESPONSE
// ============================================================================

router.post('/events/:id/rsvp', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const { rsvp } = req.body;

        if (!['Pending', 'Accepted', 'Declined', 'Tentative'].includes(rsvp)) {
            return res.status(400).json({ message: 'Invalid RSVP response.' });
        }

        const eventDoc = await CalendarEvent.findOne({ _id: req.params.id, organization: orgId, status: 'Scheduled' });
        if (!eventDoc) return res.status(404).json({ message: 'Event not found.' });

        const attendee = eventDoc.attendees.find((a) => a.user.toString() === userId);
        if (!attendee) {
            return res.status(403).json({ message: 'You are not listed as an attendee for this event.' });
        }

        attendee.rsvp = rsvp;
        attendee.respondedAt = new Date();
        await eventDoc.save();
        await syncEventReminders(eventDoc);

        return res.json({ message: `Invitation marked as ${rsvp}.`, rsvp });
    } catch (error) {
        console.error('RSVP error:', error);
        return res.status(500).json({ message: 'Failed to update RSVP.' });
    }
});

// ============================================================================
// 6. EMPLOYEE WORKING HOURS
// ============================================================================

router.get('/working-hours', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        let wh = await EmployeeWorkingHours.findOne({ organization: orgId, user: userId }).lean();
        if (!wh) {
            wh = {
                timezone: 'UTC',
                weeklySchedule: EmployeeWorkingHours.DEFAULT_WEEKLY_SCHEDULE,
                leavePeriods: []
            };
        }
        return res.json({ workingHours: wh });
    } catch (error) {
        console.error('Get working hours error:', error);
        return res.status(500).json({ message: 'Failed to load working hours.' });
    }
});

router.put('/working-hours', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const { timezone = 'UTC', weeklySchedule, leavePeriods } = req.body;

        const update = { timezone: String(timezone || 'UTC') };
        if (Array.isArray(weeklySchedule) && weeklySchedule.length === 7) {
            update.weeklySchedule = weeklySchedule.map((d) => ({
                dayOfWeek: Number(d.dayOfWeek),
                enabled: Boolean(d.enabled),
                startTime: String(d.startTime || '09:00'),
                endTime: String(d.endTime || '17:00')
            }));
        }
        if (Array.isArray(leavePeriods)) {
            update.leavePeriods = leavePeriods
                .filter((lp) => lp.startDate && lp.endDate)
                .map((lp) => ({
                    startDate: new Date(lp.startDate),
                    endDate: new Date(lp.endDate),
                    reason: String(lp.reason || 'Leave').trim().slice(0, 140)
                }));
        }

        const wh = await EmployeeWorkingHours.findOneAndUpdate(
            { organization: orgId, user: userId },
            { $set: update, $setOnInsert: { organization: orgId, user: userId } },
            { upsert: true, new: true }
        );

        return res.json({ message: 'Working hours saved.', workingHours: wh });
    } catch (error) {
        console.error('Save working hours error:', error);
        return res.status(500).json({ message: 'Failed to save working hours.' });
    }
});

// ============================================================================
// 7. SMART MEETING SCHEDULING ("FIND A TIME")
// ============================================================================

router.post('/smart-schedule', authenticate, authorizeRoles('Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const userId = getUserId(req);
        const {
            attendeeIds = [],
            durationMinutes = 30,
            rangeStart,
            rangeEnd,
            timezone = 'UTC'
        } = req.body;

        const startDt = rangeStart ? new Date(rangeStart) : new Date();
        const endDt = rangeEnd ? new Date(rangeEnd) : new Date(startDt.getTime() + 5 * 24 * 3600 * 1000);
        if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt <= startDt) {
            return res.status(400).json({ message: 'Valid preferred date range is required.' });
        }

        // Validate attendees belong to same organization
        const validIds = (Array.isArray(attendeeIds) ? attendeeIds : []).filter((id) => mongoose.Types.ObjectId.isValid(id));
        const orgUsers = await User.find(
            { _id: { $in: validIds }, organization: orgId, status: { $ne: 'Deactivated' } },
            '_id'
        ).lean();

        const result = await findOptimalMeetingSlots({
            organizationId: orgId,
            attendeeIds: orgUsers.map((u) => u._id),
            organizerId: userId,
            durationMinutes: Number(durationMinutes) || 30,
            rangeStart: startDt,
            rangeEnd: endDt,
            organizerTimezone: timezone || 'UTC'
        });

        return res.json(result);
    } catch (error) {
        console.error('Smart schedule error:', error);
        return res.status(500).json({ message: 'Failed to compute available meeting slots.' });
    }
});

// ============================================================================
// 8. PERSISTENT IN-APP REMINDERS
// ============================================================================

router.get('/reminders/due', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.json({ reminders: [] });
        const reminders = await getDueInAppReminders(userId, orgId);
        return res.json({ reminders });
    } catch (error) {
        console.error('Due reminders error:', error);
        return res.status(500).json({ message: 'Failed to load reminders.' });
    }
});

router.post('/reminders/:id/dismiss', authenticate, async (req, res) => {
    try {
        const userId = getUserId(req);
        await EventReminder.updateOne(
            { _id: req.params.id, user: userId },
            { $set: { status: 'Dismissed' } }
        );
        return res.json({ message: 'Reminder dismissed.' });
    } catch (error) {
        return res.status(500).json({ message: 'Failed to dismiss reminder.' });
    }
});

// ============================================================================
// 9. ORGANIZATION HOLIDAYS & SETTINGS
// ============================================================================

router.get('/holidays/meta', authenticate, async (req, res) => {
    try {
        const countryCode = String(req.query.countryCode || '').trim().toUpperCase();
        const countries = getCountries();
        const regions = countryCode ? getRegions(countryCode) : [];
        return res.json({ countries, regions });
    } catch (error) {
        console.error('Holiday meta error:', error);
        return res.status(500).json({ message: 'Failed to load holiday metadata.' });
    }
});

router.get('/holidays/settings', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });
        const config = await getOrganizationHolidayConfig(orgId);
        return res.json(config);
    } catch (error) {
        console.error('Get holiday settings error:', error);
        return res.status(500).json({ message: 'Failed to load holiday settings.' });
    }
});

router.put('/holidays/settings', authenticate, authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });
        const config = await updateOrganizationHolidayConfig(orgId, req.body || {});
        return res.json({ message: 'Holiday settings updated.', ...config });
    } catch (error) {
        console.error('Update holiday settings error:', error);
        return res.status(500).json({ message: 'Failed to update holiday settings.' });
    }
});

router.get('/holidays/check', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ holidays: [], nonWorkingHolidays: [] });
        const { date } = req.query;
        if (!date) return res.status(400).json({ message: 'date query parameter is required.' });
        const status = await checkDateHolidayStatus({ organizationId: orgId, date });
        return res.json(status);
    } catch (error) {
        return res.status(500).json({ message: 'Failed to check holiday status.' });
    }
});

router.get('/holidays', authenticate, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { start, end, includeDisabled } = req.query;
        const now = new Date();
        const rangeStart = start ? new Date(start) : new Date(now.getFullYear(), 0, 1);
        const rangeEnd = end ? new Date(end) : new Date(now.getFullYear(), 11, 31, 23, 59, 59);
        if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())) {
            return res.status(400).json({ message: 'Invalid date range.' });
        }

        const isAdmin = req.user.role === 'Admin' || req.user.role === 'Super Admin';
        const data = await getHolidaysForRange({
            organizationId: orgId,
            rangeStart,
            rangeEnd,
            includeDisabled: isAdmin && includeDisabled === 'true'
        });
        return res.json(data);
    } catch (error) {
        console.error('Fetch holidays error:', error);
        return res.status(500).json({ message: 'Failed to load holidays.' });
    }
});

router.post('/holidays', authenticate, authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { title, date, holidayType = 'company', isNonWorkingDay = true, description = '', countryCode = '', regionCode = '' } = req.body || {};
        if (!title || !String(title).trim()) {
            return res.status(400).json({ message: 'Holiday title is required.' });
        }
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())) {
            return res.status(400).json({ message: 'Valid date (YYYY-MM-DD) is required.' });
        }

        const doc = await OrganizationHoliday.create({
            organization: orgId,
            source: 'custom',
            title: String(title).trim(),
            date: String(date).trim(),
            originalDate: String(date).trim(),
            holidayType,
            isNonWorkingDay: Boolean(isNonWorkingDay),
            description: String(description || '').trim(),
            countryCode: String(countryCode || '').trim().toUpperCase(),
            regionCode: String(regionCode || '').trim().toUpperCase(),
            createdBy: userId,
            updatedBy: userId
        });

        return res.status(201).json({ message: 'Custom holiday created.', holiday: doc });
    } catch (error) {
        console.error('Create custom holiday error:', error);
        return res.status(500).json({ message: 'Failed to create holiday.' });
    }
});

router.post('/holidays/override', authenticate, authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { holidayKey, title, date, originalDate, holidayType, isNonWorkingDay, isExcluded, description } = req.body || {};
        if (!holidayKey) return res.status(400).json({ message: 'holidayKey is required.' });
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())) {
            return res.status(400).json({ message: 'Valid date (YYYY-MM-DD) is required.' });
        }

        const updateFields = {
            organization: orgId,
            source: 'override',
            holidayKey: String(holidayKey).trim(),
            title: String(title || 'Holiday').trim(),
            date: String(date).trim(),
            originalDate: originalDate ? String(originalDate).trim() : String(date).trim(),
            updatedBy: userId
        };
        if (holidayType) updateFields.holidayType = holidayType;
        if (typeof isNonWorkingDay === 'boolean') updateFields.isNonWorkingDay = isNonWorkingDay;
        if (typeof isExcluded === 'boolean') updateFields.isExcluded = isExcluded;
        if (description !== undefined) updateFields.description = String(description).trim();

        const doc = await OrganizationHoliday.findOneAndUpdate(
            { organization: orgId, holidayKey: updateFields.holidayKey },
            { $set: updateFields, $setOnInsert: { createdBy: userId } },
            { upsert: true, new: true }
        );

        return res.json({ message: 'Holiday override saved.', holiday: doc });
    } catch (error) {
        console.error('Override holiday error:', error);
        return res.status(500).json({ message: 'Failed to save holiday override.' });
    }
});

router.patch('/holidays/:id', authenticate, authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const doc = await OrganizationHoliday.findOne({ _id: req.params.id, organization: orgId });
        if (!doc) return res.status(404).json({ message: 'Holiday not found.' });

        const { title, date, holidayType, isNonWorkingDay, isExcluded, description } = req.body || {};
        if (title !== undefined && String(title).trim()) doc.title = String(title).trim();
        if (date !== undefined) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())) {
                return res.status(400).json({ message: 'Valid date (YYYY-MM-DD) is required.' });
            }
            doc.date = String(date).trim();
        }
        if (holidayType !== undefined) doc.holidayType = holidayType;
        if (typeof isNonWorkingDay === 'boolean') doc.isNonWorkingDay = isNonWorkingDay;
        if (typeof isExcluded === 'boolean') doc.isExcluded = isExcluded;
        if (description !== undefined) doc.description = String(description).trim();
        doc.updatedBy = userId;

        await doc.save();
        return res.json({ message: 'Holiday updated.', holiday: doc });
    } catch (error) {
        console.error('Update holiday error:', error);
        return res.status(500).json({ message: 'Failed to update holiday.' });
    }
});

router.delete('/holidays/:id', authenticate, authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const deleted = await OrganizationHoliday.findOneAndDelete({ _id: req.params.id, organization: orgId });
        if (!deleted) return res.status(404).json({ message: 'Holiday not found.' });
        return res.json({ message: deleted.source === 'override' ? 'Holiday override removed.' : 'Custom holiday deleted.' });
    } catch (error) {
        console.error('Delete holiday error:', error);
        return res.status(500).json({ message: 'Failed to delete holiday.' });
    }
});

module.exports = router;
