const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const Organization = require('../models/Organization');
const Department = require('../models/Department');
const Designation = require('../models/Designation');
const { authenticate, authorizeRoles } = require('../middleware/auth');
const { sendMail } = require('../services/mailer.service');
const { logTeamActivity } = require('../services/activity.service');
const { invalidateCache } = require('../services/cache.service');

const inviteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: { message: 'Too many invitation requests. Please try again later.' }
});

function hashToken(rawToken) {
    return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function getEmailDomain(email) {
    if (!email || !email.includes('@')) return '';
    return email.trim().toLowerCase().split('@')[1] || '';
}

async function dispatchInviteEmail({ email, organization, rawToken, inviterName, req }) {
    const protocol = req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    const baseUrl = process.env.APP_URL || `${protocol}://${host}`;
    const acceptUrl = `${baseUrl}/accept-invite.html?token=${encodeURIComponent(rawToken)}`;

    const subject = `You're invited to join ${organization.orgName} on Nexus`;
    const text = `Hi,\n\n${inviterName} has invited you to join ${organization.orgName} on Nexus Collaborative Workspace.\n\nAccept your invitation here (expires in 7 days):\n${acceptUrl}\n`;
    const html = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f6f6fb;color:#14123d;">
        <div style="background:#ffffff;border-radius:14px;padding:28px;border:1px solid #e4e2fd;">
          <h2 style="margin:0 0 12px;color:#14123d;">Join ${organization.orgName} on Nexus</h2>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;">
            <strong>${inviterName}</strong> invited you to collaborate on <strong>${organization.orgName}</strong>.
          </p>
          <a href="${acceptUrl}" style="display:inline-block;background:#3b2fd9;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;font-size:14px;">
            Accept Invitation
          </a>
          <p style="margin:18px 0 0;font-size:12px;color:#64748b;">
            This invitation expires in 7 days. If you didn't expect this email, you can safely ignore it.
          </p>
        </div>
      </div>
    `;

    try {
        await sendMail({ to: email, subject, text, html });
    } catch (err) {
        console.warn('Invitation email dispatch warning:', err.message);
    }

    if (process.env.NODE_ENV !== 'production') {
        console.log(`[DEV INVITE] ${email} -> ${acceptUrl}`);
    }
    return acceptUrl;
}

// ============================================================================
// 1. LIST INVITATIONS (ADMIN ONLY)
// ============================================================================

router.get('/', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        if (!orgId) return res.json({ invitations: [] });

        // Mark expired pending invitations automatically
        const expired = await Invitation.updateMany(
            { organization: orgId, status: 'Pending', expiresAt: { $lte: new Date() } },
            { $set: { status: 'Expired' } }
        );
        if (expired.modifiedCount) await invalidateCache(orgId, 'invitation');

        const filter = { organization: orgId };
        if (req.query.status && req.query.status !== 'ALL') {
            filter.status = req.query.status;
        }

        const invitations = await Invitation.find(filter, '-tokenHash')
            .populate('department', 'name color')
            .populate('designation', 'title')
            .populate('invitedBy', 'name email')
            .sort({ createdAt: -1 })
            .lean();

        return res.json({ invitations });
    } catch (error) {
        console.error('List invitations error:', error);
        return res.status(500).json({ message: 'Failed to retrieve invitations.' });
    }
});

// ============================================================================
// 2. CREATE INVITATION (ADMIN ONLY)
// ============================================================================

router.post('/', authenticate, authorizeRoles('Admin'), inviteLimiter, async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        if (!orgId) return res.status(400).json({ message: 'Organization context required.' });

        const { email, role, departmentId, designationId } = req.body;
        if (!email || !email.trim()) {
            return res.status(400).json({ message: 'Corporate email address is required.' });
        }

        const normalizedEmail = email.trim().toLowerCase();
        const domain = getEmailDomain(normalizedEmail);
        if (!domain) {
            return res.status(400).json({ message: 'Please enter a valid email address.' });
        }

        const organization = await Organization.findById(orgId);
        if (!organization) {
            return res.status(404).json({ message: 'Organization not found.' });
        }

        if (organization.allowedDomains && organization.allowedDomains.length > 0) {
            const allowed = organization.allowedDomains.some((d) => domain === d || domain.endsWith('.' + d));
            if (!allowed) {
                return res.status(400).json({
                    message: `Email domain "@${domain}" is not authorized for ${organization.orgName}. Allowed: ${organization.allowedDomains.join(', ')}`
                });
            }
        }

        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser) {
            return res.status(409).json({ message: 'An employee with this email already exists.' });
        }

        // Prevent duplicate active pending invitation
        const existingPending = await Invitation.findOne({
            organization: orgId,
            email: normalizedEmail,
            status: 'Pending',
            expiresAt: { $gt: new Date() }
        });
        if (existingPending) {
            return res.status(409).json({ message: 'An active pending invitation already exists for this email.' });
        }

        let validDept = null;
        if (departmentId) {
            const dept = await Department.findOne({ _id: departmentId, organization: orgId });
            if (!dept) return res.status(400).json({ message: 'Invalid department.' });
            validDept = dept._id;
        }

        let validDesig = null;
        if (designationId) {
            const desig = await Designation.findOne({ _id: designationId, organization: orgId });
            if (!desig) return res.status(400).json({ message: 'Invalid designation.' });
            validDesig = desig._id;
        }

        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        const inviter = await User.findById(req.user.id, 'name email');

        const invitation = await Invitation.create({
            organization: orgId,
            email: normalizedEmail,
            role: role === 'Admin' ? 'Admin' : 'Member',
            department: validDept,
            designation: validDesig,
            invitedBy: req.user.id,
            tokenHash,
            status: 'Pending',
            expiresAt
        });
        await invalidateCache(orgId, 'invitation');

        await dispatchInviteEmail({
            email: normalizedEmail,
            organization,
            rawToken,
            inviterName: inviter?.name || 'An administrator',
            req
        });

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id,
            eventType: 'member_invited',
            targetType: 'Invitation',
            targetId: invitation._id,
            targetLabel: normalizedEmail,
            department: validDept,
            summary: `Invited ${normalizedEmail} (${invitation.role})`
        });

        const populated = await Invitation.findById(invitation._id, '-tokenHash')
            .populate('department', 'name color')
            .populate('designation', 'title')
            .populate('invitedBy', 'name email');

        return res.status(201).json({
            message: 'Invitation sent successfully.',
            invitation: populated
        });
    } catch (error) {
        console.error('Create invitation error:', error);
        return res.status(500).json({ message: 'Failed to create invitation.' });
    }
});

// ============================================================================
// 3. RESEND / REPLACE INVITATION (ADMIN ONLY)
// ============================================================================

router.post('/:id/resend', authenticate, authorizeRoles('Admin'), inviteLimiter, async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        const invitation = await Invitation.findOne({ _id: req.params.id, organization: orgId });
        if (!invitation) {
            return res.status(404).json({ message: 'Invitation not found.' });
        }

        if (invitation.status === 'Accepted') {
            return res.status(400).json({ message: 'This invitation has already been accepted.' });
        }

        const organization = await Organization.findById(orgId);
        const inviter = await User.findById(req.user.id, 'name email');
        const rawToken = crypto.randomBytes(32).toString('hex');

        invitation.tokenHash = hashToken(rawToken);
        invitation.status = 'Pending';
        invitation.expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        invitation.revokedAt = null;
        await invitation.save();
        await invalidateCache(orgId, 'invitation');

        await dispatchInviteEmail({
            email: invitation.email,
            organization,
            rawToken,
            inviterName: inviter?.name || 'An administrator',
            req
        });

        return res.json({ message: 'Invitation resent with a fresh 7-day link.' });
    } catch (error) {
        console.error('Resend invitation error:', error);
        return res.status(500).json({ message: 'Failed to resend invitation.' });
    }
});

// ============================================================================
// 4. REVOKE INVITATION (ADMIN ONLY)
// ============================================================================

router.patch('/:id/revoke', authenticate, authorizeRoles('Admin'), async (req, res) => {
    try {
        const orgId = req.user.organizationId;
        const invitation = await Invitation.findOne({ _id: req.params.id, organization: orgId });
        if (!invitation) {
            return res.status(404).json({ message: 'Invitation not found.' });
        }

        if (invitation.status === 'Accepted') {
            return res.status(400).json({ message: 'Accepted invitations cannot be revoked.' });
        }

        invitation.status = 'Revoked';
        invitation.revokedAt = new Date();
        await invitation.save();
        await invalidateCache(orgId, 'invitation');

        await logTeamActivity({
            organization: orgId,
            actor: req.user.id,
            eventType: 'invitation_revoked',
            targetType: 'Invitation',
            targetId: invitation._id,
            targetLabel: invitation.email,
            summary: `Revoked invitation for ${invitation.email}`,
            visibility: 'admin'
        });

        return res.json({ message: 'Invitation revoked.' });
    } catch (error) {
        console.error('Revoke invitation error:', error);
        return res.status(500).json({ message: 'Failed to revoke invitation.' });
    }
});

// ============================================================================
// 5. PUBLIC INVITATION VALIDATION & ACCEPTANCE
// ============================================================================

router.get('/accept/:token', async (req, res) => {
    try {
        const tokenHash = hashToken(req.params.token);
        const invitation = await Invitation.findOne({ tokenHash })
            .populate('organization', 'orgName orgId')
            .populate('department', 'name')
            .populate('designation', 'title');

        if (!invitation) {
            return res.status(404).json({ message: 'Invalid invitation link.' });
        }
        if (invitation.status === 'Revoked') {
            return res.status(400).json({ message: 'This invitation has been revoked.' });
        }
        if (invitation.status === 'Accepted') {
            return res.status(400).json({ message: 'This invitation has already been accepted.' });
        }
        if (invitation.expiresAt <= new Date()) {
            invitation.status = 'Expired';
            await invitation.save();
            await invalidateCache(invitation.organization?._id, 'invitation');
            return res.status(400).json({ message: 'This invitation has expired. Ask your administrator for a replacement.' });
        }

        return res.json({
            email: invitation.email,
            role: invitation.role,
            organizationName: invitation.organization?.orgName || 'Nexus',
            departmentName: invitation.department?.name || null,
            designationTitle: invitation.designation?.title || null
        });
    } catch (error) {
        console.error('Verify invitation error:', error);
        return res.status(500).json({ message: 'Failed to verify invitation.' });
    }
});

router.post('/accept', inviteLimiter, async (req, res) => {
    try {
        const { token, name, password } = req.body;
        if (!token || !name || !name.trim() || !password || password.length < 8) {
            return res.status(400).json({ message: 'Valid invitation token, full name, and a password (8+ chars) are required.' });
        }

        const tokenHash = hashToken(token);
        const invitation = await Invitation.findOne({ tokenHash });
        if (!invitation) {
            return res.status(404).json({ message: 'Invalid invitation token.' });
        }
        if (invitation.status !== 'Pending') {
            return res.status(400).json({ message: `This invitation is ${invitation.status.toLowerCase()}.` });
        }
        if (invitation.expiresAt <= new Date()) {
            invitation.status = 'Expired';
            await invitation.save();
            await invalidateCache(invitation.organization, 'invitation');
            return res.status(400).json({ message: 'This invitation has expired.' });
        }

        const existingUser = await User.findOne({ email: invitation.email });
        if (existingUser) {
            return res.status(409).json({ message: 'An account with this email already exists.' });
        }

        const newUser = await User.create({
            name: name.trim(),
            email: invitation.email,
            password,
            role: invitation.role,
            organization: invitation.organization,
            department: invitation.department || null,
            designation: invitation.designation || null,
            joiningDate: new Date(),
            status: 'Active'
        });

        await Organization.updateOne(
            { _id: invitation.organization },
            {
                $push: {
                    members: {
                        user: newUser._id,
                        role: invitation.role === 'Admin' ? 'Admin' : 'Member',
                        joinedAt: new Date()
                    }
                }
            }
        );

        invitation.status = 'Accepted';
        invitation.acceptedAt = new Date();
        invitation.acceptedUser = newUser._id;
        await invitation.save();
        await invalidateCache(invitation.organization, 'member');

        await logTeamActivity({
            organization: invitation.organization,
            actor: newUser._id,
            eventType: 'member_joined',
            targetType: 'User',
            targetId: newUser._id,
            targetLabel: newUser.name,
            department: invitation.department || null,
            summary: `${newUser.name} accepted their invitation and joined`
        });

        return res.status(201).json({
            message: 'Account created successfully. You can now sign in.'
        });
    } catch (error) {
        console.error('Accept invitation error:', error);
        return res.status(500).json({ message: 'Failed to accept invitation.' });
    }
});

module.exports = router;
