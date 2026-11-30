const mongoose = require('mongoose');

const departmentSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        name: {
            type: String,
            required: [true, 'Department name is required'],
            trim: true,
            maxlength: 80
        },
        description: {
            type: String,
            trim: true,
            maxlength: 300,
            default: ''
        },
        icon: {
            type: String,
            trim: true,
            default: 'bi-diagram-3'
        },
        color: {
            type: String,
            trim: true,
            default: '#3b2fd9'
        },
        manager: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        archived: {
            type: Boolean,
            default: false
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        }
    },
    { timestamps: true }
);

departmentSchema.index({ organization: 1, name: 1 }, { unique: true });

module.exports = mongoose.model('Department', departmentSchema);
