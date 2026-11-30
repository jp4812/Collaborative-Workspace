const mongoose = require('mongoose');

const eventReminderSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        event: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'CalendarEvent',
            required: true,
            index: true
        },
        occurrenceStart: {
            type: Date,
            required: true
        },
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true
        },
        minutesBefore: {
            type: Number,
            required: true,
            min: 0
        },
        triggerAt: {
            type: Date,
            required: true
        },
        channel: {
            type: String,
            enum: ['in_app', 'email'],
            default: 'in_app'
        },
        status: {
            type: String,
            enum: ['Pending', 'Sent', 'Dismissed', 'Cancelled'],
            default: 'Pending'
        },
        sentAt: {
            type: Date,
            default: null
        },
        dedupeKey: {
            type: String,
            required: true,
            unique: true
        }
    },
    { timestamps: true }
);

eventReminderSchema.index({ status: 1, triggerAt: 1 });
eventReminderSchema.index({ user: 1, status: 1, triggerAt: 1 });

module.exports = mongoose.model('EventReminder', eventReminderSchema);
