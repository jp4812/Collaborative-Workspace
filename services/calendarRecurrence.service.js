const { RRule } = require('rrule');
const { DateTime } = require('luxon');

// Limit expansion to the date-based presets supported by the drawer.
function validRule(value) {
    if (!/^(?:RRULE:)?FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;COUNT=[1-9]\d{0,3}|;UNTIL=\d{8}T\d{6}Z)?$/.test(value)) return false;
    try {
        const { until } = RRule.parseString(value);
        return !until || Number.isFinite(+until);
    } catch {
        return false;
    }
}

/**
 * Expand a CalendarEvent (single or recurring) into concrete occurrence objects
 * intersecting [rangeStart, rangeEnd).
 */
function expandEventOccurrences(eventDoc, rangeStart, rangeEnd) {
    const startDate = new Date(eventDoc.startTime);
    const endDate = new Date(eventDoc.endTime);
    const durationMs = Math.max(60000, endDate.getTime() - startDate.getTime());

    // Non-recurring event
    if (!eventDoc.rruleString) {
        if (startDate < rangeEnd && endDate > rangeStart) {
            return [{
                ...eventDoc,
                occurrenceId: String(eventDoc._id),
                occurrenceDate: startDate.toISOString().slice(0, 10),
                isRecurringInstance: false,
                startTime: startDate,
                endTime: endDate
            }];
        }
        return [];
    }

    const tz = eventDoc.allDay ? 'UTC' : eventDoc.timezone || 'UTC';
    const dtStart = DateTime.fromJSDate(startDate, { zone: tz });

    let rule;
    try {
        if (!validRule(eventDoc.rruleString)) throw new Error('Unsupported recurrence');
        const parsedOpts = RRule.parseString(eventDoc.rruleString);
        // Anchor dtstart in UTC representing the local wall-clock time for DST-safe expansion
        parsedOpts.dtstart = new Date(Date.UTC(
            dtStart.year,
            dtStart.month - 1,
            dtStart.day,
            dtStart.hour,
            dtStart.minute,
            dtStart.second
        ));
        rule = new RRule(parsedOpts);
    } catch {
        // Fallback to single instance if malformed rrule
        if (startDate < rangeEnd && endDate > rangeStart) {
            return [{
                ...eventDoc,
                occurrenceId: String(eventDoc._id),
                occurrenceDate: startDate.toISOString().slice(0, 10),
                isRecurringInstance: false,
                startTime: startDate,
                endTime: endDate
            }];
        }
        return [];
    }

    // Pad query window by +/- 1 day to account for timezone offsets
    const padStart = new Date(rangeStart.getTime() - durationMs - 24 * 60 * 60 * 1000);
    const padEnd = new Date(rangeEnd.getTime() + 24 * 60 * 60 * 1000);
    const rawDates = rule.between(padStart, padEnd, true);

    const exceptionMap = new Map();
    for (const ex of (eventDoc.exceptions || [])) {
        exceptionMap.set(ex.occurrenceDate, ex);
        // Include moved exceptions even when the original date is outside the window.
        if (ex.status === 'modified' && ex.startTime < rangeEnd && ex.endTime > rangeStart &&
            !rawDates.some(d => d.toISOString().slice(0, 10) === ex.occurrenceDate)) {
            rawDates.push(new Date(ex.occurrenceDate));
        }
    }

    const occurrences = [];
    for (const d of rawDates) {
        // Convert wall-clock UTC date back into event's IANA timezone, then to real UTC JS Date
        const localOcc = DateTime.fromObject(
            {
                year: d.getUTCFullYear(),
                month: d.getUTCMonth() + 1,
                day: d.getUTCDate(),
                hour: d.getUTCHours(),
                minute: d.getUTCMinutes(),
                second: d.getUTCSeconds()
            },
            { zone: tz }
        );
        const occDateStr = localOcc.toISODate();
        const ex = exceptionMap.get(occDateStr);

        if (ex && ex.status === 'cancelled') {
            continue;
        }

        const occStart = ex && ex.status === 'modified' && ex.startTime
            ? new Date(ex.startTime)
            : localOcc.toJSDate();
        const occEnd = ex && ex.status === 'modified' && ex.endTime
            ? new Date(ex.endTime)
            : new Date(occStart.getTime() + durationMs);

        if (occStart < rangeEnd && occEnd > rangeStart) {
            occurrences.push({
                ...eventDoc,
                occurrenceId: `${eventDoc._id}::${occDateStr}`,
                occurrenceDate: occDateStr,
                isRecurringInstance: true,
                series: { startTime: startDate, endTime: endDate, title: eventDoc.title,
                    description: eventDoc.description, location: eventDoc.location, meetingLink: eventDoc.meetingLink },
                allDayStartDate: eventDoc.allDay ? occStart.toISOString().slice(0, 10) : null,
                allDayEndDate: eventDoc.allDay ? occEnd.toISOString().slice(0, 10) : null,
                isModifiedOccurrence: Boolean(ex && ex.status === 'modified'),
                title: ex?.title || eventDoc.title,
                description: ex?.description !== undefined ? ex.description : eventDoc.description,
                location: ex?.location !== undefined ? ex.location : eventDoc.location,
                meetingLink: ex?.meetingLink !== undefined ? ex.meetingLink : eventDoc.meetingLink,
                startTime: occStart,
                endTime: occEnd
            });
        }
    }

    return occurrences;
}

module.exports = {
    expandEventOccurrences, validRule
};
