const { DateTime } = require('luxon');
const CalendarEvent = require('../models/CalendarEvent');
const EmployeeWorkingHours = require('../models/EmployeeWorkingHours');
const User = require('../models/User');
const { DEFAULT_WEEKLY_SCHEDULE } = require('../models/EmployeeWorkingHours');
const { expandEventOccurrences } = require('./calendarRecurrence.service');
const { getNonWorkingHolidayMap } = require('./holiday.service');

/**
 * Half-open interval overlap: [aStart, aEnd) overlaps [bStart, bEnd)
 * iff aStart < bEnd && aEnd > bStart
 */
function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && aEnd > bStart;
}

/**
 * Merge sorted or unsorted half-open intervals [[startMs, endMs], ...]
 */
function mergeIntervals(intervals) {
    if (!intervals.length) return [];
    const sorted = intervals
        .filter((iv) => iv[1] > iv[0])
        .sort((a, b) => a[0] - b[0]);
    if (!sorted.length) return [];

    const merged = [[sorted[0][0], sorted[0][1]]];
    for (let i = 1; i < sorted.length; i++) {
        const [s, e] = sorted[i];
        const last = merged[merged.length - 1];
        if (s <= last[1]) {
            last[1] = Math.max(last[1], e);
        } else {
            merged.push([s, e]);
        }
    }
    return merged;
}

/**
 * Subtract busy intervals from an available interval [availStart, availEnd).
 */
function subtractBusyFromInterval(availStart, availEnd, mergedBusy) {
    let free = [[availStart, availEnd]];
    for (const [bStart, bEnd] of mergedBusy) {
        if (bEnd <= availStart) continue;
        if (bStart >= availEnd) break;
        const next = [];
        for (const [fStart, fEnd] of free) {
            if (!intervalsOverlap(fStart, fEnd, bStart, bEnd)) {
                next.push([fStart, fEnd]);
            } else {
                if (bStart > fStart) next.push([fStart, bStart]);
                if (bEnd < fEnd) next.push([bEnd, fEnd]);
            }
        }
        free = next;
        if (!free.length) break;
    }
    return free;
}

/**
 * Intersect two sorted lists of disjoint half-open intervals.
 */
function intersectIntervalLists(listA, listB) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < listA.length && j < listB.length) {
        const start = Math.max(listA[i][0], listB[j][0]);
        const end = Math.min(listA[i][1], listB[j][1]);
        if (start < end) out.push([start, end]);
        if (listA[i][1] < listB[j][1]) i++;
        else j++;
    }
    return out;
}

/**
 * Build working-hour free intervals for a user across [rangeStart, rangeEnd).
 */
function getWorkingHourIntervals(whDoc, rangeStart, rangeEnd, orgWorkingDays = null, nonWorkingHolidayMap = null, orgTimezone = 'UTC') {
    const tz = whDoc?.timezone || orgTimezone || 'UTC';
    const hasCustomSchedule = Boolean(whDoc?.weeklySchedule && whDoc.weeklySchedule.length);
    const schedule = hasCustomSchedule
        ? whDoc.weeklySchedule
        : DEFAULT_WEEKLY_SCHEDULE.map((d) => ({
            ...d,
            enabled: Array.isArray(orgWorkingDays) && orgWorkingDays.length
                ? orgWorkingDays.includes(d.dayOfWeek)
                : d.enabled
        }));
    const dayMap = new Map(schedule.map((d) => [d.dayOfWeek, d]));

    let cursor = DateTime.fromJSDate(rangeStart, { zone: tz }).startOf('day');
    const endDt = DateTime.fromJSDate(rangeEnd, { zone: tz }).endOf('day');
    const intervals = [];

    while (cursor <= endDt) {
        // Check organization non-working holidays using org timezone date
        const orgDateStr = cursor.setZone(orgTimezone || tz).toISODate();
        if (nonWorkingHolidayMap && nonWorkingHolidayMap.has(orgDateStr)) {
            cursor = cursor.plus({ days: 1 });
            continue;
        }

        // Luxon weekday: 1=Mon..7=Sun -> JS getDay: 0=Sun..6=Sat
        const jsDay = cursor.weekday % 7;
        const cfg = dayMap.get(jsDay);
        if (cfg && cfg.enabled) {
            const [sh, sm] = String(cfg.startTime || '09:00').split(':').map(Number);
            const [eh, em] = String(cfg.endTime || '17:00').split(':').map(Number);
            const wStart = cursor.set({ hour: sh || 9, minute: sm || 0, second: 0, millisecond: 0 });
            const wEnd = cursor.set({ hour: eh || 17, minute: em || 0, second: 0, millisecond: 0 });
            if (wEnd > wStart) {
                const sMs = Math.max(rangeStart.getTime(), wStart.toMillis());
                const eMs = Math.min(rangeEnd.getTime(), wEnd.toMillis());
                if (sMs < eMs) intervals.push([sMs, eMs]);
            }
        }
        cursor = cursor.plus({ days: 1 });
    }
    return intervals;
}

/**
 * Fetch busy intervals for a set of users within [rangeStart, rangeEnd).
 * Excludes cancelled events and events where the user has Declined.
 */
async function fetchUsersBusyDetails({ organizationId, userIds, rangeStart, rangeEnd, excludeEventId = null }) {
    const query = {
        organization: organizationId,
        status: 'Scheduled',
        $or: [
            { organizer: { $in: userIds } },
            { 'attendees.user': { $in: userIds } }
        ],
        $and: [
            {
                $or: [
                    { rruleString: null, startTime: { $lt: rangeEnd }, endTime: { $gt: rangeStart } },
                    { rruleString: { $ne: null }, startTime: { $lt: rangeEnd } }
                ]
            }
        ]
    };

    if (excludeEventId) {
        query._id = { $ne: excludeEventId };
    }

    const [events, workingHoursDocs, users, holidayInfo] = await Promise.all([
        CalendarEvent.find(query).lean(),
        EmployeeWorkingHours.find({ organization: organizationId, user: { $in: userIds } }).lean(),
        User.find({ _id: { $in: userIds }, organization: organizationId }, 'name email availability').lean(),
        getNonWorkingHolidayMap({ organizationId, rangeStart, rangeEnd })
    ]);

    const whMap = new Map(workingHoursDocs.map((w) => [w.user.toString(), w]));
    const userMap = new Map(users.map((u) => [u._id.toString(), u]));
    const busyByUser = new Map(userIds.map((id) => [id.toString(), []]));

    for (const ev of events) {
        const occurrences = expandEventOccurrences(ev, rangeStart, rangeEnd);
        for (const occ of occurrences) {
            const sMs = new Date(occ.startTime).getTime();
            const eMs = new Date(occ.endTime).getTime();
            const orgIdStr = ev.organizer.toString();

            if (busyByUser.has(orgIdStr)) {
                busyByUser.get(orgIdStr).push({
                    startMs: sMs,
                    endMs: eMs,
                    type: 'confirmed',
                    title: occ.visibility === 'private' ? 'Busy' : occ.title,
                    eventId: ev._id
                });
            }

            for (const att of (ev.attendees || [])) {
                const uid = att.user.toString();
                if (uid === orgIdStr || !busyByUser.has(uid)) continue;
                if (att.rsvp === 'Declined') continue;
                busyByUser.get(uid).push({
                    startMs: sMs,
                    endMs: eMs,
                    type: att.rsvp === 'Accepted' ? 'confirmed' : 'tentative',
                    rsvp: att.rsvp,
                    title: occ.visibility === 'private' ? 'Busy' : occ.title,
                    eventId: ev._id
                });
            }
        }
    }

    // Add Leave periods & User.availability On Leave
    for (const uid of userIds.map((id) => id.toString())) {
        const wh = whMap.get(uid);
        if (wh?.leavePeriods?.length) {
            for (const lp of wh.leavePeriods) {
                const ls = new Date(lp.startDate).getTime();
                const le = new Date(lp.endDate).getTime();
                if (intervalsOverlap(ls, le, rangeStart.getTime(), rangeEnd.getTime())) {
                    busyByUser.get(uid).push({
                        startMs: Math.max(ls, rangeStart.getTime()),
                        endMs: Math.min(le, rangeEnd.getTime()),
                        type: 'leave',
                        title: lp.reason || 'On Leave'
                    });
                }
            }
        }
        const u = userMap.get(uid);
        if (u?.availability?.status === 'On Leave') {
            const exp = u.availability.expiresAt ? new Date(u.availability.expiresAt).getTime() : rangeEnd.getTime();
            busyByUser.get(uid).push({
                startMs: rangeStart.getTime(),
                endMs: Math.min(exp, rangeEnd.getTime()),
                type: 'leave',
                title: 'Employee On Leave'
            });
        }
    }

    return {
        busyByUser,
        whMap,
        userMap,
        nonWorkingHolidayMap: holidayInfo?.map || new Map(),
        orgSettings: holidayInfo?.settings || {}
    };
}

/**
 * Conflict detection for event creation or rescheduling.
 */
async function detectConflicts({ organizationId, userIds, startTime, endTime, excludeEventId = null }) {
    const rangeStart = new Date(startTime);
    const rangeEnd = new Date(endTime);
    const reqS = rangeStart.getTime();
    const reqE = rangeEnd.getTime();

    const { busyByUser, whMap, userMap, nonWorkingHolidayMap, orgSettings } = await fetchUsersBusyDetails({
        organizationId,
        userIds,
        rangeStart,
        rangeEnd,
        excludeEventId
    });

    const conflicts = [];

    // Organization non-working holiday check
    const orgTz = orgSettings?.timezone || 'UTC';
    let hCursor = DateTime.fromJSDate(rangeStart, { zone: orgTz }).startOf('day');
    const hEnd = DateTime.fromJSDate(rangeEnd, { zone: orgTz }).startOf('day');
    const seenHolKeys = new Set();
    while (hCursor <= hEnd) {
        const dStr = hCursor.toISODate();
        const hols = nonWorkingHolidayMap.get(dStr) || [];
        for (const h of hols) {
            if (seenHolKeys.has(h.holidayKey)) continue;
            seenHolKeys.add(h.holidayKey);
            conflicts.push({
                userId: null,
                userName: 'Organization',
                severity: 'warning',
                type: 'holiday',
                holidayName: h.title,
                holidayDate: h.date,
                reason: `Falls on non-working holiday: ${h.title} (${h.date})`
            });
        }
        hCursor = hCursor.plus({ days: 1 });
    }

    for (const uid of userIds.map((id) => id.toString())) {
        const u = userMap.get(uid);
        const userName = u?.name || 'Employee';
        const items = busyByUser.get(uid) || [];

        for (const item of items) {
            if (intervalsOverlap(item.startMs, item.endMs, reqS, reqE)) {
                conflicts.push({
                    userId: uid,
                    userName,
                    severity: item.type === 'tentative' ? 'warning' : 'conflict',
                    reason: item.type === 'leave'
                        ? `${userName} is on leave`
                        : (item.type === 'tentative'
                            ? `${userName} has a ${item.rsvp?.toLowerCase() || 'tentative'} event`
                            : `${userName} has an overlapping event`)
                });
            }
        }

        // Working hours check
        const wh = whMap.get(uid);
        const workIntervals = getWorkingHourIntervals(wh, rangeStart, rangeEnd, orgSettings?.workingDays, nonWorkingHolidayMap, orgTz);
        const covered = workIntervals.some(([ws, we]) => reqS >= ws && reqE <= we);
        if (!covered) {
            conflicts.push({
                userId: uid,
                userName,
                severity: 'warning',
                reason: `Outside ${userName}'s configured working hours (${wh?.timezone || 'UTC'})`
            });
        }
    }

    return {
        hasHardConflicts: conflicts.some((c) => c.severity === 'conflict'),
        hasHolidayWarning: conflicts.some((c) => c.type === 'holiday'),
        conflicts
    };
}

/**
 * Smart Meeting Time Recommendation Engine (Deterministic Interval Intersection)
 */
async function findOptimalMeetingSlots({
    organizationId,
    attendeeIds,
    organizerId,
    durationMinutes = 30,
    rangeStart,
    rangeEnd,
    organizerTimezone = 'UTC',
    maxSlots = 8
}) {
    const allUserIds = Array.from(new Set([organizerId.toString(), ...attendeeIds.map((id) => id.toString())]));
    const durationMs = Math.max(15, Number(durationMinutes) || 30) * 60 * 1000;
    const stepMs = durationMinutes <= 30 ? 15 * 60 * 1000 : 30 * 60 * 1000;

    const { busyByUser, whMap, userMap, nonWorkingHolidayMap, orgSettings } = await fetchUsersBusyDetails({
        organizationId,
        userIds: allUserIds,
        rangeStart,
        rangeEnd
    });

    const orgTz = orgSettings?.timezone || 'UTC';
    let commonFree = null;
    const timeline = [];

    for (const uid of allUserIds) {
        const u = userMap.get(uid);
        const wh = whMap.get(uid);
        const workIntervals = getWorkingHourIntervals(wh, rangeStart, rangeEnd, orgSettings?.workingDays, nonWorkingHolidayMap, orgTz);

        // Merge confirmed + leave intervals as hard blocks; tentative/pending can be noted
        const hardBusy = mergeIntervals(
            (busyByUser.get(uid) || [])
                .filter((b) => b.type !== 'tentative')
                .map((b) => [b.startMs, b.endMs])
        );

        let userFree = [];
        for (const [ws, we] of workIntervals) {
            userFree.push(...subtractBusyFromInterval(ws, we, hardBusy));
        }
        userFree = mergeIntervals(userFree);

        if (commonFree === null) {
            commonFree = userFree;
        } else {
            commonFree = intersectIntervalLists(commonFree, userFree);
        }

        timeline.push({
            userId: uid,
            name: u?.name || 'Employee',
            timezone: wh?.timezone || 'UTC',
            availabilityStatus: u?.availability?.status || 'Available',
            busyBlocks: hardBusy.map(([s, e]) => ({
                start: new Date(s).toISOString(),
                end: new Date(e).toISOString()
            }))
        });
    }

    const candidates = [];
    for (const [fStart, fEnd] of (commonFree || [])) {
        if (fEnd - fStart < durationMs) continue;
        // Align slot start to 15-minute boundary
        let cursor = Math.ceil(fStart / (15 * 60 * 1000)) * (15 * 60 * 1000);
        while (cursor + durationMs <= fEnd) {
            const localStart = DateTime.fromMillis(cursor, { zone: organizerTimezone });
            const hour = localStart.hour + localStart.minute / 60;
            // Rank higher for core mid-day hours (10:00 - 16:00) and earlier days
            let score = 80;
            if (hour >= 10 && hour <= 15.5) score += 15;
            else if (hour >= 9 && hour <= 17) score += 8;
            if (localStart.minute === 0) score += 5;

            const reasons = ['All attendees free', 'Within working hours'];
            if (hour >= 10 && hour <= 15.5) reasons.push('Core collaboration hours');

            candidates.push({
                start: new Date(cursor).toISOString(),
                end: new Date(cursor + durationMs).toISOString(),
                score: Math.min(100, score),
                reasons
            });
            cursor += stepMs;
            if (candidates.length >= 60) break;
        }
        if (candidates.length >= 60) break;
    }

    candidates.sort((a, b) => b.score - a.score || new Date(a.start) - new Date(b.start));
    const slots = candidates.slice(0, maxSlots);

    const suggestions = [];
    if (!slots.length) {
        if (durationMinutes > 30) {
            suggestions.push(`Try a shorter duration (e.g., ${Math.max(15, Math.floor(durationMinutes / 2))} minutes).`);
        }
        suggestions.push('Try expanding the preferred date range by 3–5 business days.');
    }

    return {
        slots,
        timeline,
        suggestions
    };
}

module.exports = {
    intervalsOverlap,
    mergeIntervals,
    detectConflicts,
    findOptimalMeetingSlots
};
