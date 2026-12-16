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
const { readCache, writeCache, invalidateCache } = require('../services/cache.service');
const { expandEventOccurrences, validRule } = require('../services/calendarRecurrence.service');
const { getDueInAppReminders } = require('../services/reminder.service');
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

// authenticate refreshes the caller's current organization, department and role.
router.use(authenticate, (req, res, next) => {
    if (!getOrgId(req)) {
        return res.status(403).json({ message: 'An active organization account is required.' });
    }
    req.calendarAdmin = ['Admin', 'Super Admin'].includes(req.user.role);
    next();
});

router.param('id', (req, res, next, id) => {
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Invalid record ID.' });
    next();
});

function workspaceFilter(req) {
    const query = { organization: getOrgId(req) };
    if (!req.calendarAdmin) query.$or = [{ owner: req.user.id }, { members: req.user.id }];
    return query;
}

router.get('/options', async (req, res) => {
    const organization = getOrgId(req);
    const [workspaces, departments, users] = await Promise.all([
        Workspace.find(workspaceFilter(req), req.calendarAdmin ? 'name owner members' : 'name').lean(),
        Department.find(req.calendarAdmin ? { organization } : { organization, _id: req.caller.department || null }, 'name').lean(),
        req.calendarAdmin ? User.find({ organization, status: 'Active' }, 'name email department').lean() : []
    ]);
    res.json({ currentUser: req.caller, workspaces, departments, users });
});

function getOrgId(req) {
    return req.user.organizationId || null;
}

function getUserId(req) {
    return (req.user.id || req.user._id).toString();
}

function validDay(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && DateTime.fromISO(value).isValid;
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
        const recipients = { organization: eventDoc.organization, status: 'Active', _id: { $in: ids } };
        if (eventDoc.scope === 'department') recipients.department = eventDoc.department;
        if (eventDoc.scope === 'workspace') {
            const ws = await Workspace.findOne({ organization: eventDoc.organization, _id: eventDoc.workspace }).lean();
            if (!ws) return;
            recipients.$and = [{ _id: { $in: [ws.owner, ...ws.members] } }];
        }
        const users = await User.find(recipients, 'email').lean();
        const startStr = eventDoc.allDay ? eventDoc.allDayStartDate :
            DateTime.fromJSDate(eventDoc.startTime, { zone: eventDoc.timezone }).toFormat('ccc, dd LLL yyyy HH:mm ZZZZ');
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

router.get('/events', async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ events: [] });

        const userId = getUserId(req);
        const isAdmin = req.calendarAdmin;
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

        if (!(rangeEnd > rangeStart) || rangeEnd - rangeStart > 370 * 86400000) {
            return res.status(400).json({ message: 'Choose a valid range of at most 370 days.' });
        }

        const caller = req.caller;
        const workspaces = await Workspace.find(workspaceFilter(req), '_id').lean();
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

        // All-day dates are floating calendar days, independent of the viewer's offset.
        const dayStart = start ? DateTime.fromISO(start, { setZone: true }).toISODate() : rangeStart.toISOString().slice(0, 10);
        const dayEnd = end ? DateTime.fromISO(end, { setZone: true }).toISODate() : rangeEnd.toISOString().slice(0, 10);
        if (!dayStart || !dayEnd) return res.status(400).json({ message: 'Use ISO calendar dates.' });
        const q = String(search).trim().toLowerCase();
        const cache = await readCache('calendar', req.user, {
            start: start || 'rolling-' + dayStart, end: end || 'rolling-' + dayEnd,
            scope, workspaceId, departmentId, category, attendeeId, ownership, rsvp,
            includeTasks, search: q, role: req.user.role, department: callerDeptId,
            access: [...authorizedWsSet].sort().join(',')
        });
        if (cache.data) return res.json(cache.data);

        const startUtc = new Date(dayStart);
        const endUtc = new Date(dayEnd);
        // Build MongoDB date-range + authorization filter
        const query = {
            organization: new mongoose.Types.ObjectId(orgId),
            status: 'Scheduled',
            $or: [
                { rruleString: null, startTime: { $lt: new Date(+rangeEnd + 86400000) }, endTime: { $gt: new Date(+rangeStart - 86400000) } },
                { rruleString: { $ne: null }, startTime: { $lt: new Date(+rangeEnd + 86400000) } },
                { exceptions: { $elemMatch: { startTime: { $lt: rangeEnd }, endTime: { $gt: rangeStart } } } }
            ]
        };

        if (category && category !== 'ALL') {
            query.category = String(category);
        }
        if (workspaceId && workspaceId !== 'ALL' && mongoose.Types.ObjectId.isValid(workspaceId)) {
            query.workspace = new mongoose.Types.ObjectId(workspaceId);
        }
        if (departmentId && departmentId !== 'ALL' && mongoose.Types.ObjectId.isValid(departmentId)) {
            query.department = new mongoose.Types.ObjectId(departmentId);
        }

        // Apply visibility before populating identities or expanding a series.
        const participant = [{ organizer: userId }, { 'attendees.user': userId }];
        query.$and = [
            { $or: [{ visibility: { $ne: 'private' } }, ...participant] },
            { $or: [{ scope: { $ne: 'personal' } }, ...participant] }
        ];
        if (!isAdmin) {
            query.$and.push({ $or: [
                { scope: { $in: ['personal', 'organization'] } },
                { scope: 'workspace', workspace: { $in: authorizedWsIds } },
                ...(callerDeptId ? [{ scope: 'department', department: callerDeptId }] : [])
            ] });
        }
        const rawEvents = await CalendarEvent.find(query)
            .populate({ path: 'organizer', select: 'name email avatarUrl', match: { organization: orgId } })
            .populate({ path: 'attendees.user', select: 'name email avatarUrl', match: { organization: orgId } })
            .populate({ path: 'workspace', select: 'name', match: { organization: orgId } })
            .populate({ path: 'department', select: 'name color', match: { organization: orgId } })
            .lean();

        const expandedResults = [];
        const seenOccurrenceIds = new Set();

        for (const ev of rawEvents) {
            ev.attendees = ev.attendees.filter(a => a.user);
            const orgStr = ev.organizer?._id?.toString() || ev.organizer?.toString();
            const isOrganizer = orgStr === userId;
            const myAttendee = (ev.attendees || []).find((a) => (a.user?._id || a.user).toString() === userId);
            const isAttendee = Boolean(myAttendee);

            // Scope-specific filtering
            if (scope === 'personal') {
                if (!isOrganizer && !isAttendee) continue;
            } else if (scope === 'workspace') {
                if (ev.scope !== 'workspace') continue;
            } else if (scope === 'department') {
                if (ev.scope !== 'department') continue;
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

            const occurrences = expandEventOccurrences(ev, ev.allDay ? startUtc : rangeStart, ev.allDay ? endUtc : rangeEnd);
            for (const occ of occurrences) {
                if (seenOccurrenceIds.has(occ.occurrenceId)) continue;
                seenOccurrenceIds.add(occ.occurrenceId);
                if (q) {
                    const matchTitle = (occ.title || '').toLowerCase().includes(q);
                    const matchDesc = (occ.description || '').toLowerCase().includes(q);
                    const matchLoc = (occ.location || '').toLowerCase().includes(q);
                    if (!matchTitle && !matchDesc && !matchLoc) continue;
                }
                delete occ.exceptions;
                expandedResults.push({
                    ...occ,
                    sourceType: 'event',
                    myRsvp: myAttendee ? myAttendee.rsvp : (isOrganizer ? 'Accepted' : null),
                    canEdit: isAdmin && (ev.scope !== 'personal' && ev.visibility !== 'private' || isOrganizer)
                });
            }
        }

        // My Calendar: include user's own scheduled leave periods (unavailability)
        if (ownership === 'all' && rsvp === 'all' && !query.workspace && !query.department && (scope === 'all' || scope === 'personal') && (category === '' || category === 'ALL' || category === 'Personal Event')) {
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
        const shouldIncludeTasks = includeTasks !== 'false' && ownership === 'all' && rsvp === 'all' && !query.department &&
            (category === '' || category === 'ALL' || category === 'Task Deadline') &&
            (scope === 'all' || scope === 'personal' || scope === 'workspace');

        if (shouldIncludeTasks && authorizedWsIds.length > 0) {
            const taskFilter = {
                workspace: workspaceId && workspaceId !== 'ALL' && authorizedWsSet.has(workspaceId)
                    ? new mongoose.Types.ObjectId(workspaceId)
                    : { $in: authorizedWsIds },
                dueDate: { $ne: null, $gte: startUtc, $lt: endUtc }
            };
            if (scope === 'personal') {
                taskFilter.assignedTo = new mongoose.Types.ObjectId(userId);
            } else if (attendeeId && attendeeId !== 'ALL' && mongoose.Types.ObjectId.isValid(attendeeId)) {
                taskFilter.assignedTo = new mongoose.Types.ObjectId(attendeeId);
            }

            const [tasks, holInfo] = await Promise.all([
                Task.find(taskFilter)
                    .populate({ path: 'assignedTo', select: 'name email avatarUrl', match: { organization: orgId } })
                    .populate('workspace', 'name owner')
                    .lean(),
                getNonWorkingHolidayMap({ organizationId: orgId, rangeStart, rangeEnd })
            ]);
            const nwMap = holInfo?.map || new Map();

            for (const t of tasks) {
                if (q && !(t.title || '').toLowerCase().includes(q)) continue;
                const occId = `task::${t._id}`;
                if (seenOccurrenceIds.has(occId)) continue;
                seenOccurrenceIds.add(occId);
                const due = new Date(t.dueDate);
                const endDue = new Date(+due + 86400000);
                const dueDateStr = due.toISOString().slice(0, 10);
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
                    allDayStartDate: dueDateStr,
                    allDayEndDate: endDue.toISOString().slice(0, 10),
                    taskStatus: t.status,
                    taskPriority: t.priority,
                    assignedTo: t.assignedTo || null,
                    workspace: t.workspace ? { _id: t.workspace._id, name: t.workspace.name } : null,
                    holidayWarning: holsOnDue.length
                        ? { title: holsOnDue[0].title, date: holsOnDue[0].date, holidayType: holsOnDue[0].holidayType }
                        : null,
                    canEdit: false
                });
            }
        }

        expandedResults.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
        // Keep personal appointments, leave reasons and meeting credentials out of Redis.
        const hasPrivateDetails = expandedResults.some(event =>
            event.scope === 'personal' || event.visibility === 'private' ||
            event.sourceType === 'leave' || event.meetingLink || event.series?.meetingLink
        );
        if (!hasPrivateDetails) await writeCache(cache, { events: expandedResults });
        return res.json({ events: expandedResults });
    } catch (error) {
        console.error('Calendar fetch events error:', error);
        return res.status(500).json({ message: 'Failed to load calendar events.' });
    }
});

// ============================================================================
// 2. CREATE AND UPDATE EVENTS
// ============================================================================

const eventAdmin = authorizeRoles('Admin', 'Super Admin');

async function editableEvent(req) {
    return CalendarEvent.findOne({
        _id: req.params.id, organization: getOrgId(req), status: 'Scheduled',
        $or: [{ organizer: req.user.id }, { scope: { $ne: 'personal' }, visibility: { $ne: 'private' } }]
    });
}

async function validateAudience(event, body) {
    const organization = event.organization;
    const users = { organization, status: 'Active' };
    const workspace = body.workspaceId === undefined ? event.workspace : body.workspaceId;
    const department = body.departmentId === undefined ? event.department : body.departmentId;
    event.workspace = null;
    event.department = null;
    if (event.scope === 'workspace') {
        if (!mongoose.isObjectIdOrHexString(workspace)) return 'Select a workspace.';
        const ws = await Workspace.findOne({ _id: workspace, organization }, 'owner members').lean();
        if (!ws) return 'Workspace unavailable.';
        event.workspace = ws._id;
        users._id = { $in: [ws.owner, ...ws.members] };
    }
    if (event.scope === 'department') {
        if (!mongoose.isObjectIdOrHexString(department) || !await Department.exists({ _id: department, organization })) {
            return 'Select a valid department.';
        }
        event.department = department;
        users.department = department;
    }
    const previous = new Map(event.attendees.map(a => [String(a.user), a]));
    const ids = body.attendeeIds ?? [...previous.keys()];
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && mongoose.isObjectIdOrHexString(id))) {
        return 'Invalid attendees.';
    }
    const invited = [...new Set(ids)].filter(id => id !== String(event.organizer));
    if (invited.length && await User.countDocuments({ ...users, $and: [{ _id: { $in: invited } }] }) !== invited.length) {
        return 'Choose active attendees within the selected calendar.';
    }
    event.attendees = invited.map(id => previous.get(id) || { user: id, rsvp: 'Pending' });
}

async function saveEvent(req, res) {
    const body = req.body || {};
    const creating = !req.params.id;
    const event = creating ? new CalendarEvent({ organization: getOrgId(req), organizer: req.user.id }) : await editableEvent(req);
    if (!event) return res.status(404).json({ message: 'Event unavailable.' });
    const invalid = message => res.status(400).json({ message });
    if (body.reminders !== undefined && (!Array.isArray(body.reminders) ||
        body.reminders.some(r => !Number.isInteger(r?.minutesBefore)))) return invalid('Choose valid reminder times.');
    if (body.editMode && !['series', 'single'].includes(body.editMode)) return invalid('Invalid edit mode.');
    const single = body.editMode === 'single';
    if (single && (!event.rruleString || !validDay(body.occurrenceDate))) return invalid('Select a recurring occurrence.');
    let target = event;
    if (single) {
        const day = DateTime.fromISO(body.occurrenceDate, { zone: event.allDay ? 'UTC' : event.timezone });
        const original = expandEventOccurrences({ ...event.toObject(), exceptions: [] },
            day.toJSDate(), day.plus({ days: 1 }).toJSDate()).find(o => o.occurrenceDate === body.occurrenceDate);
        if (!original) return invalid('This occurrence is outside the series.');
        const previous = event.exceptions.find(ex => ex.occurrenceDate === body.occurrenceDate);
        target = { occurrenceDate: body.occurrenceDate, startTime: original.startTime, endTime: original.endTime,
            ...previous?.toObject(), status: 'modified' };
    }
    for (const key of ['title', 'description', 'location', 'meetingLink']) {
        if (body[key] !== undefined) target[key] = String(body[key]).trim();
    }
    if (!isValidHttpUrl(target.meetingLink)) return invalid('Use an HTTP or HTTPS meeting link.');
    if (!single) {
        for (const key of ['scope', 'visibility', 'category', 'timezone', 'allDay', 'rruleString', 'reminders']) {
            if (body[key] !== undefined) event[key] = body[key];
        }
        if (!event.title) return invalid('Enter a title.');
        if (['Task Deadline', 'Holiday'].includes(event.category)) return invalid('Use the board or holiday settings for this category.');
        if (!DateTime.now().setZone(event.timezone).isValid) return invalid('Enter a valid timezone.');
        if (event.rruleString && !validRule(event.rruleString)) return invalid('Choose a supported recurrence.');
        const problem = await validateAudience(event, body);
        if (problem) return invalid(problem);
    }
    for (const key of ['start', 'end']) {
        const time = key + 'Time';
        const day = 'allDay' + (key === 'start' ? 'Start' : 'End') + 'Date';
        if (event.allDay) {
            const value = body[day] ?? (body[time] ? String(body[time]).slice(0, 10) : target[time]?.toISOString().slice(0, 10));
            if (!validDay(value)) return invalid('Choose valid all-day dates.');
            target[time] = new Date(value);
            if (!single) event[day] = value;
        } else {
            if (!single) event[day] = null;
            if (body[time] !== undefined) target[time] = new Date(body[time]);
        }
    }
    if (!target.startTime || !target.endTime || !(target.endTime > target.startTime)) return invalid('End must be after start.');
    if (single) {
        event.exceptions = event.exceptions.filter(ex => ex.occurrenceDate !== body.occurrenceDate);
        event.exceptions.push(target);
    } else if (!event.rruleString) event.exceptions = [];
    if (event.rruleString && target.endTime - target.startTime > 366 * 86400000) {
        return invalid('Recurring events cannot last more than a year per occurrence.');
    }
    try { await event.validate(); } catch (error) { return invalid(error.message); }
    await event.save();
    await invalidateCache(event.organization, 'event');
    notifyAttendeesByEmail(event, creating ? 'New Invitation' : 'Event Updated');
    res.status(creating ? 201 : 200).json({ event });
}

router.post('/events', eventAdmin, calendarWriteLimiter, saveEvent);
router.patch('/events/:id', eventAdmin, calendarWriteLimiter, saveEvent);

// ============================================================================
// 4. CANCEL / DELETE EVENT (SINGLE OCCURRENCE OR SERIES)
// ============================================================================

router.delete('/events/:id', authorizeRoles('Admin', 'Super Admin'), async (req, res) => {
    try {
        const { editMode = 'series', occurrenceDate } = req.query;
        const eventDoc = await editableEvent(req);
        if (!eventDoc) return res.status(404).json({ message: 'Event unavailable.' });
        if (!['series', 'single', 'delete'].includes(editMode)) return res.status(400).json({ message: 'Invalid cancellation mode.' });
        if (editMode === 'delete') {
            await eventDoc.deleteOne();
            await invalidateCache(eventDoc.organization, 'event');
            await EventReminder.deleteMany({ event: eventDoc._id, organization: getOrgId(req) });
            notifyAttendeesByEmail(eventDoc, 'Event Deleted');
            return res.json({ message: 'Event deleted.' });
        }
        if (editMode === 'single') {
            if (!eventDoc.rruleString || !validDay(occurrenceDate)) return res.status(400).json({ message: 'Invalid occurrence.' });
            const idx = eventDoc.exceptions.findIndex((ex) => ex.occurrenceDate === occurrenceDate);
            const cancelEx = { occurrenceDate, status: 'cancelled' };
            if (idx >= 0) eventDoc.exceptions[idx] = cancelEx;
            else eventDoc.exceptions.push(cancelEx);
            await eventDoc.save();
            await invalidateCache(eventDoc.organization, 'event');
            return res.json({ message: 'Occurrence cancelled.' });
        }

        eventDoc.status = 'Cancelled';
        eventDoc.cancelledAt = new Date();
        await eventDoc.save();
        await invalidateCache(eventDoc.organization, 'event');
        await EventReminder.updateMany({ event: eventDoc._id, status: { $in: ['Pending', 'Sent'] } }, { $set: { status: 'Cancelled' } });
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

router.post('/events/:id/rsvp', async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const { rsvp } = req.body;

        if (!['Pending', 'Accepted', 'Declined', 'Tentative'].includes(rsvp)) {
            return res.status(400).json({ message: 'Invalid RSVP response.' });
        }

        const eventDoc = await CalendarEvent.findOne({ _id: req.params.id, organization: orgId, status: 'Scheduled' });
        if (!eventDoc) return res.status(404).json({ message: 'Event not found.' });

        if (!req.calendarAdmin && (
            (eventDoc.scope === 'department' && (!req.caller.department || !req.caller.department.equals(eventDoc.department))) ||
            (eventDoc.scope === 'workspace' && !await Workspace.exists({ ...workspaceFilter(req), _id: eventDoc.workspace }))
        )) return res.status(403).json({ message: 'Calendar access denied.' });
        const attendee = eventDoc.attendees.find((a) => a.user.toString() === userId);
        if (!attendee) {
            return res.status(403).json({ message: 'You are not listed as an attendee for this event.' });
        }

        attendee.rsvp = rsvp;
        attendee.respondedAt = rsvp === 'Pending' ? null : new Date();
        await eventDoc.save();
        await invalidateCache(orgId, 'event');

        return res.json({ message: `Invitation marked as ${rsvp}.`, rsvp });
    } catch (error) {
        console.error('RSVP error:', error);
        return res.status(500).json({ message: 'Failed to update RSVP.' });
    }
});

// ============================================================================
// 8. PERSISTENT IN-APP REMINDERS
// ============================================================================

router.get('/reminders/due', async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.json({ reminders: [] });
        const access = req.calendarAdmin ? {} : {
            $or: [
                { scope: { $in: ['personal', 'organization'] } },
                { scope: 'workspace', workspace: { $in: await Workspace.find(workspaceFilter(req)).distinct('_id') } },
                ...(req.caller.department ? [{ scope: 'department', department: req.caller.department }] : [])
            ]
        };
        const reminders = await getDueInAppReminders(userId, orgId, access);
        return res.json({ reminders });
    } catch (error) {
        console.error('Due reminders error:', error);
        return res.status(500).json({ message: 'Failed to load reminders.' });
    }
});

router.post('/reminders/:id/dismiss', async (req, res) => {
    try {
        const userId = getUserId(req);
        await EventReminder.updateOne(
            { _id: req.params.id, organization: getOrgId(req), user: userId },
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

router.get('/holidays/meta', async (req, res) => {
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

router.get('/holidays/settings', async (req, res) => {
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

router.put('/holidays/settings', authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });
        const country = req.body?.countryCode;
        const region = req.body?.regionCode;
        if ((country && !getCountries().some(c => c.code === country)) ||
            (region && !getRegions(country).some(r => r.code === region))) {
            return res.status(400).json({ message: 'Choose a valid country and region.' });
        }
        if (req.body?.timezone && !DateTime.now().setZone(req.body.timezone).isValid) {
            return res.status(400).json({ message: 'Enter a valid timezone.' });
        }
        const config = await updateOrganizationHolidayConfig(orgId, req.body || {});
        await invalidateCache(orgId, 'holiday');
        return res.json({ message: 'Holiday settings updated.', ...config });
    } catch (error) {
        console.error('Update holiday settings error:', error);
        return res.status(500).json({ message: 'Failed to update holiday settings.' });
    }
});

router.get('/holidays/check', async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.json({ holidays: [], nonWorkingHolidays: [] });
        const { date } = req.query;
        if (!date) return res.status(400).json({ message: 'date query parameter is required.' });
        const cache = await readCache('holidays', req.user, { date });
        if (cache.data) return res.json(cache.data);
        const status = await checkDateHolidayStatus({ organizationId: orgId, date });
        await writeCache(cache, status);
        return res.json(status);
    } catch (error) {
        return res.status(500).json({ message: 'Failed to check holiday status.' });
    }
});

router.get('/holidays', async (req, res) => {
    try {
        const orgId = getOrgId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { start, end, includeDisabled } = req.query;
        const now = new Date();
        const rangeStart = start ? new Date(start) : new Date(now.getFullYear(), 0, 1);
        const rangeEnd = end ? new Date(end) : new Date(now.getFullYear(), 11, 31, 23, 59, 59);
        if (!(rangeEnd > rangeStart) || rangeEnd - rangeStart > 370 * 86400000) {
            return res.status(400).json({ message: 'Choose a valid range of at most 370 days.' });
        }

        const showDisabled = req.calendarAdmin && includeDisabled === 'true';
        const cache = await readCache('holidays', req.user, {
            start, end, includeDisabled: showDisabled, year: rangeStart.getFullYear()
        });
        if (cache.data) return res.json(cache.data);
        const data = await getHolidaysForRange({
            organizationId: orgId,
            rangeStart,
            rangeEnd,
            includeDisabled: showDisabled
        });
        const from = start && DateTime.fromISO(start, { setZone: true }).toISODate();
        const until = end && DateTime.fromISO(end, { setZone: true });
        const through = until && until.minus({ milliseconds: 1 }).toISODate();
        data.holidays = data.holidays.filter(h => (!from || h.date >= from) && (!through || h.date <= through));
        await writeCache(cache, data);
        return res.json(data);
    } catch (error) {
        console.error('Fetch holidays error:', error);
        return res.status(500).json({ message: 'Failed to load holidays.' });
    }
});

router.post('/holidays', authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { title, date, holidayType = 'company', isNonWorkingDay = true, description = '', countryCode = '', regionCode = '' } = req.body || {};
        if (!title || !String(title).trim()) {
            return res.status(400).json({ message: 'Holiday title is required.' });
        }
        if (!date || !validDay(date)) {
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

        await invalidateCache(orgId, 'holiday');
        return res.status(201).json({ message: 'Custom holiday created.', holiday: doc });
    } catch (error) {
        console.error('Create custom holiday error:', error);
        return res.status(500).json({ message: 'Failed to create holiday.' });
    }
});

router.post('/holidays/override', authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { holidayKey, title, date, originalDate, holidayType, isNonWorkingDay, isExcluded, description } = req.body || {};
        if (!holidayKey) return res.status(400).json({ message: 'holidayKey is required.' });
        if (!date || !validDay(date)) {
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
            { upsert: true, returnDocument: 'after', runValidators: true }
        );

        await invalidateCache(orgId, 'holiday');
        return res.json({ message: 'Holiday override saved.', holiday: doc });
    } catch (error) {
        console.error('Override holiday error:', error);
        return res.status(500).json({ message: 'Failed to save holiday override.' });
    }
});

router.patch('/holidays/:id', authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const userId = getUserId(req);
        const doc = await OrganizationHoliday.findOne({ _id: req.params.id, organization: orgId });
        if (!doc) return res.status(404).json({ message: 'Holiday not found.' });

        const { title, date, holidayType, isNonWorkingDay, isExcluded, description } = req.body || {};
        if (title !== undefined && String(title).trim()) doc.title = String(title).trim();
        if (date !== undefined) {
            if (!validDay(date)) {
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
        await invalidateCache(orgId, 'holiday');
        return res.json({ message: 'Holiday updated.', holiday: doc });
    } catch (error) {
        console.error('Update holiday error:', error);
        return res.status(500).json({ message: 'Failed to update holiday.' });
    }
});

router.delete('/holidays/:id', authorizeRoles('Admin', 'Super Admin'), calendarWriteLimiter, async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const deleted = await OrganizationHoliday.findOneAndDelete({ _id: req.params.id, organization: orgId });
        if (!deleted) return res.status(404).json({ message: 'Holiday not found.' });
        await invalidateCache(orgId, 'holiday');
        return res.json({ message: deleted.source === 'override' ? 'Holiday override removed.' : 'Custom holiday deleted.' });
    } catch (error) {
        console.error('Delete holiday error:', error);
        return res.status(500).json({ message: 'Failed to delete holiday.' });
    }
});

router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error('Calendar request failed', error);
    res.status(500).json({ message: 'Calendar request failed. Refresh and try again.' });
});

module.exports = router;
