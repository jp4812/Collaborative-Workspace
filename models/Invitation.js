const mongoose = require('mongoose');

const invitationSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true
        },
        role: {
            type: String,
            enum: ['Admin', 'Member'],
            default: 'Member'
        },
        department: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Department',
            default: null
        },
        designation: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Designation',
            default: null
        },
        invitedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        tokenHash: {
            type: String,
            required: true,
            index: true
        },
        status: {
            type: String,
            enum: ['Pending', 'Accepted', 'Expired', 'Revoked'],
            default: 'Pending'
        },
        expiresAt: {
            type: Date,
            required: true
        },
        acceptedAt: {
            type: Date,
            default: null
        },
        acceptedUser: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        revokedAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

invitationSchema.index({ organization: 1, email: 1, status: 1 });
invitationSchema.index({ organization: 1, createdAt: -1 });

module.exports = mongoose.model('Invitation', invitationSchema);
