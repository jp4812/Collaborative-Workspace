const mongoose = require('mongoose');

const organizationHolidaySchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        // 'custom' = admin-created company/regional holiday; 'override' = override or exclusion for an auto-generated holiday
        source: {
            type: String,
            enum: ['custom', 'override'],
            required: true,
            default: 'custom'
        },
        // Stable identifier for auto-generated holidays (e.g., "IN-GJ::2026-05-01::gujarat-day")
        holidayKey: {
            type: String,
            trim: true,
            default: null
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 140
        },
        // Date-only string YYYY-MM-DD (no timezone shift)
        date: {
            type: String,
            required: true,
            match: /^\d{4}-\d{2}-\d{2}$/
        },
        originalDate: {
            type: String,
            default: null
        },
        holidayType: {
            type: String,
            enum: ['public', 'regional', 'company', 'optional'],
            default: 'company'
        },
        countryCode: {
            type: String,
            trim: true,
            uppercase: true,
            default: ''
        },
        regionCode: {
            type: String,
            trim: true,
            uppercase: true,
            default: ''
        },
        isNonWorkingDay: {
            type: Boolean,
            default: true
        },
        isExcluded: {
            type: Boolean,
            default: false
        },
        description: {
            type: String,
            trim: true,
            maxlength: 300,
            default: ''
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        }
    },
    { timestamps: true }
);

organizationHolidaySchema.index(
    { organization: 1, holidayKey: 1 },
    { unique: true, partialFilterExpression: { holidayKey: { $type: 'string' } } }
);
organizationHolidaySchema.index({ organization: 1, date: 1 });

module.exports = mongoose.model('OrganizationHoliday', organizationHolidaySchema);
