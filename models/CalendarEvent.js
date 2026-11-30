const mongoose = require('mongoose');

const attendeeSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        rsvp: {
            type: String,
            enum: ['Pending', 'Accepted', 'Declined', 'Tentative'],
            default: 'Pending'
        },
        respondedAt: {
            type: Date,
            default: null
        }
    },
    { _id: false }
);

const recurrenceExceptionSchema = new mongoose.Schema(
    {
        occurrenceDate: {
            type: String,
            required: true,
            trim: true
        },
        status: {
            type: String,
            enum: ['cancelled', 'modified'],
            required: true
        },
        title: { type: String, trim: true, maxlength: 160 },
        description: { type: String, trim: true, maxlength: 4000 },
        startTime: { type: Date },
        endTime: { type: Date },
        location: { type: String, trim: true, maxlength: 200 },
        meetingLink: { type: String, trim: true, maxlength: 500 }
    },
    { _id: false }
);

const calendarEventSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        workspace: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Workspace',
            default: null
        },
        department: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Department',
            default: null
        },
        organizer: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        title: {
            type: String,
            required: [true, 'Event title is required'],
            trim: true,
            maxlength: 160
        },
        description: {
            type: String,
            trim: true,
            maxlength: 4000,
            default: ''
        },
        category: {
            type: String,
            enum: [
                'Meeting',
                'Task Deadline',
                'Milestone',
                'Sprint',
                'Review',
                'Training',
                'Holiday',
                'Team Event',
                'Personal Event',
                'Organization Event',
                'Workspace Event'
            ],
            default: 'Meeting'
        },
        startTime: {
            type: Date,
            required: true
        },
        endTime: {
            type: Date,
            required: true
        },
        timezone: {
            type: String,
            trim: true,
            default: 'UTC'
        },
        allDay: {
            type: Boolean,
            default: false
        },
        allDayStartDate: {
            type: String,
            default: null
        },
        allDayEndDate: {
            type: String,
            default: null
        },
        scope: {
            type: String,
            enum: ['personal', 'workspace', 'department', 'organization'],
            default: 'personal'
        },
        visibility: {
            type: String,
            enum: ['public', 'private', 'workspace', 'department', 'organization'],
            default: 'workspace'
        },
        location: {
            type: String,
            trim: true,
            maxlength: 200,
            default: ''
        },
        meetingLink: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ''
        },
        attendees: {
            type: [attendeeSchema],
            default: []
        },
        rruleString: {
            type: String,
            trim: true,
            default: null
        },
        recurrenceSeriesEnd: {
            type: Date,
            default: null
        },
        exceptions: {
            type: [recurrenceExceptionSchema],
            default: []
        },
        reminders: {
            type: [{ minutesBefore: { type: Number, min: 0, max: 43200 } }],
            default: [{ minutesBefore: 15 }]
        },
        status: {
            type: String,
            enum: ['Scheduled', 'Cancelled'],
            default: 'Scheduled'
        },
        cancelledAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

calendarEventSchema.index({ organization: 1, status: 1, startTime: 1, endTime: 1 });
calendarEventSchema.index({ organization: 1, 'attendees.user': 1, startTime: 1 });
calendarEventSchema.index({ organization: 1, organizer: 1, startTime: 1 });
calendarEventSchema.index({ organization: 1, workspace: 1, startTime: 1 });
calendarEventSchema.index({ organization: 1, department: 1, startTime: 1 });
calendarEventSchema.index({ organization: 1, rruleString: 1 });

module.exports = mongoose.model('CalendarEvent', calendarEventSchema);
