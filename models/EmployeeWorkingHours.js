const mongoose = require('mongoose');

const DEFAULT_WEEKLY_SCHEDULE = [
    { dayOfWeek: 0, enabled: false, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 1, enabled: true, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 2, enabled: true, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 3, enabled: true, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 4, enabled: true, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 5, enabled: true, startTime: '09:00', endTime: '17:00' },
    { dayOfWeek: 6, enabled: false, startTime: '09:00', endTime: '17:00' }
];

const dayScheduleSchema = new mongoose.Schema(
    {
        dayOfWeek: { type: Number, min: 0, max: 6, required: true },
        enabled: { type: Boolean, default: true },
        startTime: { type: String, default: '09:00' },
        endTime: { type: String, default: '17:00' }
    },
    { _id: false }
);

const leavePeriodSchema = new mongoose.Schema(
    {
        startDate: { type: Date, required: true },
        endDate: { type: Date, required: true },
        reason: { type: String, trim: true, maxlength: 140, default: 'Leave' }
    },
    { _id: true }
);

const employeeWorkingHoursSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        timezone: {
            type: String,
            trim: true,
            default: 'UTC'
        },
        weeklySchedule: {
            type: [dayScheduleSchema],
            default: () => DEFAULT_WEEKLY_SCHEDULE.map((d) => ({ ...d }))
        },
        leavePeriods: {
            type: [leavePeriodSchema],
            default: []
        }
    },
    { timestamps: true }
);

employeeWorkingHoursSchema.index({ organization: 1, user: 1 }, { unique: true });

module.exports = mongoose.model('EmployeeWorkingHours', employeeWorkingHoursSchema);
module.exports.DEFAULT_WEEKLY_SCHEDULE = DEFAULT_WEEKLY_SCHEDULE;
