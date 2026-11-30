const mongoose = require('mongoose');

const announcementSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 140
        },
        content: {
            type: String,
            required: true,
            trim: true,
            maxlength: 4000
        },
        author: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        audienceType: {
            type: String,
            enum: ['organization', 'department', 'workspace'],
            default: 'organization'
        },
        targetDepartment: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Department',
            default: null
        },
        targetWorkspace: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Workspace',
            default: null
        },
        priority: {
            type: String,
            enum: ['Normal', 'Important', 'Urgent'],
            default: 'Normal'
        },
        pinned: {
            type: Boolean,
            default: false
        },
        publishAt: {
            type: Date,
            default: Date.now
        },
        expiresAt: {
            type: Date,
            default: null
        },
        archived: {
            type: Boolean,
            default: false
        },
        acknowledgmentRequired: {
            type: Boolean,
            default: false
        },
        acknowledgments: [
            {
                user: {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: 'User',
                    required: true
                },
                acknowledgedAt: {
                    type: Date,
                    default: Date.now
                }
            }
        ]
    },
    { timestamps: true }
);

announcementSchema.index({ organization: 1, archived: 1, pinned: -1, publishAt: -1 });

module.exports = mongoose.model('Announcement', announcementSchema);
