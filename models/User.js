const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true
        },
        password: {
            type: String,
            required: true
        },
        role: {
            type: String,
            enum: ['Admin', 'Super Admin', 'Member'],
            default: 'Member'
        },
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization'
        },
        otpEnabled: {
            type: Boolean,
            default: false
        },
        status: {
            type: String,
            enum: ['Active', 'Deactivated'],
            default: 'Active'
        },
        deactivatedAt: {
            type: Date,
            default: null
        },
        avatarUrl: {
            type: String,
            trim: true,
            default: ''
        },
        bio: {
            type: String,
            trim: true,
            maxlength: 280,
            default: ''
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
        reportingManager: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        joiningDate: {
            type: Date,
            default: Date.now
        },
        skills: [
            {
                name: { type: String, required: true, trim: true },
                level: {
                    type: String,
                    enum: ['Beginner', 'Intermediate', 'Advanced', 'Expert'],
                    default: 'Intermediate'
                }
            }
        ],
        availability: {
            status: {
                type: String,
                enum: ['Available', 'Busy', 'Focus Mode', 'On Leave'],
                default: 'Available'
            },
            message: { type: String, trim: true, maxlength: 120, default: '' },
            expiresAt: { type: Date, default: null },
            updatedAt: { type: Date, default: Date.now }
        },
        weeklyCapacityHours: {
            type: Number,
            default: 40,
            min: 1,
            max: 168
        }
    },
    { timestamps: true }
);

userSchema.index({ organization: 1, status: 1 });
userSchema.index({ organization: 1, department: 1 });
userSchema.index({ organization: 1, 'skills.name': 1 });

// Modern async pre-save hook (no next parameter needed)
userSchema.pre('save', async function () {
    if (!this.isModified('password')) return;
    // Prevent re-hashing if password is already a valid bcrypt hash
    if (typeof this.password === 'string' && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(this.password)) {
        return;
    }
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
    return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model('User', userSchema);