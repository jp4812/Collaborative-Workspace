const mongoose = require('mongoose');

const designationSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Organization',
            required: true,
            index: true
        },
        title: {
            type: String,
            required: [true, 'Designation title is required'],
            trim: true,
            maxlength: 80
        },
        level: {
            type: Number,
            default: 1,
            min: 1,
            max: 10
        },
        description: {
            type: String,
            trim: true,
            maxlength: 200,
            default: ''
        }
    },
    { timestamps: true }
);

designationSchema.index({ organization: 1, title: 1 }, { unique: true });

module.exports = mongoose.model('Designation', designationSchema);
