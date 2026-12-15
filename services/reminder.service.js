const EventReminder = require('../models/EventReminder');
const CalendarEvent = require('../models/CalendarEvent');
const { expandEventOccurrences } = require('./calendarRecurrence.service');

// Materialize only due occurrences while the calendar is open. No worker required.
async function getDueInAppReminders(user, organization, access = {}) {
    const now = Date.now();
    const start = new Date(now - 2 * 3600000);
    const end = new Date(now + 30 * 86400000 + 1);
    const events = await CalendarEvent.find({
        organization, status: 'Scheduled', 'reminders.0': { $exists: true },
        $and: [
            access,
            { $or: [{ organizer: user }, { attendees: { $elemMatch: { user, rsvp: { $ne: 'Declined' } } } }] },
            { $or: [{ startTime: { $gte: start, $lt: end } }, { rruleString: { $ne: null } }] }
        ]
    }).lean();
    const due = [];
    for (const event of events) {
        for (const occurrence of expandEventOccurrences(event, start, end)) {
            const occurrenceStart = occurrence.startTime;
            if (occurrenceStart < start) continue;
            for (const { minutesBefore } of event.reminders) {
                const triggerAt = new Date(+occurrenceStart - minutesBefore * 60000);
                if (triggerAt > now) continue;
                const dedupeKey = `${event._id}:${occurrenceStart.toISOString()}:${user}:${minutesBefore}:in_app`;
                const reminder = await EventReminder.findOneAndUpdate(
                    { dedupeKey },
                    { $setOnInsert: { user, organization, event: event._id, occurrenceStart,
                        minutesBefore, triggerAt, status: 'Sent', sentAt: new Date(now) } },
                    { upsert: true, returnDocument: 'after' }
                ).lean();
                if (reminder.status !== 'Dismissed') {
                    due.push({ _id: reminder._id, occurrenceStart, event: { title: occurrence.title } });
                }
            }
        }
    }
    return due.sort((a, b) => a.occurrenceStart - b.occurrenceStart);
}

module.exports = { getDueInAppReminders };
