const mongoose = require('mongoose');

const teamActivitySchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        actor: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        eventType: {
            type: String,
            required: true,
            enum: [
                'member_joined',
                'member_provisioned',
                'member_invited',
                'invitation_revoked',
                'department_created',
                'department_updated',
                'department_assigned',
                'designation_updated',
                'manager_updated',
                'workspace_membership_changed',
                'task_assigned',
                'task_completed',
                'announcement_published',
                'member_deactivated',
                'member_reactivated',
                'role_updated'
            ]
        },
        targetType: {
            type: String,
            enum: ['User', 'Department', 'Designation', 'Workspace', 'Task', 'Invitation', 'Announcement'],
            default: 'User'
        },
        targetId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        targetLabel: {
            type: String,
            trim: true,
            default: ''
        },
        department: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Department',
            default: null
        },
        workspace: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Workspace',
            default: null
        },
        summary: {
            type: String,
            required: true,
            trim: true
        },
        visibility: {
            type: String,
            enum: ['all', 'admin'],
            default: 'all'
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        }
    },
    { timestamps: true }
);

teamActivitySchema.index({ organization: 1, createdAt: -1 });
teamActivitySchema.index({ organization: 1, actor: 1, createdAt: -1 });
teamActivitySchema.index({ organization: 1, eventType: 1, createdAt: -1 });

module.exports = mongoose.model('TeamActivity', teamActivitySchema);
