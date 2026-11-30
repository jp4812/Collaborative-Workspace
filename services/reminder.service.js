const EventReminder = require('../models/EventReminder');

/**
 * Sync persistent MongoDB EventReminder records for an event's next occurrence.
 * Designed to be Render-safe and directly consumable by a future BullMQ/Redis worker.
 */
async function syncEventReminders(eventDoc) {
    if (!eventDoc || !eventDoc._id) return;

    // Cancel any existing pending reminders for this event before recreating
    await EventReminder.updateMany(
        { event: eventDoc._id, status: 'Pending' },
        { $set: { status: 'Cancelled' } }
    );

    if (eventDoc.status === 'Cancelled') return;

    const reminderConfigs = eventDoc.reminders || [];
    if (!reminderConfigs.length) return;

    const occStart = new Date(eventDoc.startTime);
    const recipientIds = Array.from(
        new Set([
            eventDoc.organizer.toString(),
            ...(eventDoc.attendees || [])
                .filter((a) => a.rsvp !== 'Declined')
                .map((a) => a.user.toString())
        ])
    );

    const docs = [];
    for (const userId of recipientIds) {
        for (const r of reminderConfigs) {
            const mins = Number(r.minutesBefore);
            if (Number.isNaN(mins) || mins < 0) continue;
            const triggerAt = new Date(occStart.getTime() - mins * 60 * 1000);
            const dedupeKey = `${eventDoc._id}:${occStart.toISOString()}:${userId}:${mins}:in_app`;
            docs.push({
                organization: eventDoc.organization,
                event: eventDoc._id,
                occurrenceStart: occStart,
                user: userId,
                minutesBefore: mins,
                triggerAt,
                channel: 'in_app',
                status: 'Pending',
                dedupeKey
            });
        }
    }

    if (!docs.length) return;

    try {
        await EventReminder.insertMany(docs, { ordered: false });
    } catch {
        // Ignore duplicate dedupeKey conflicts on idempotent sync
    }
}

/**
 * Fetch due in-app reminders for a user (triggerAt <= now, event in the future or recent).
 */
async function getDueInAppReminders(userId, organizationId) {
    const now = new Date();
    const reminders = await EventReminder.find({
        organization: organizationId,
        user: userId,
        channel: 'in_app',
        status: { $in: ['Pending', 'Sent'] },
        triggerAt: { $lte: now },
        occurrenceStart: { $gte: new Date(now.getTime() - 2 * 60 * 60 * 1000) }
    })
        .populate('event', 'title category startTime endTime location meetingLink status')
        .sort({ triggerAt: -1 })
        .limit(10)
        .lean();

    const valid = reminders.filter((r) => r.event && r.event.status !== 'Cancelled');
    const pendingIds = valid.filter((r) => r.status === 'Pending').map((r) => r._id);
    if (pendingIds.length) {
        await EventReminder.updateMany(
            { _id: { $in: pendingIds } },
            { $set: { status: 'Sent', sentAt: now } }
        );
    }
    return valid;
}

module.exports = {
    syncEventReminders,
    getDueInAppReminders
};
