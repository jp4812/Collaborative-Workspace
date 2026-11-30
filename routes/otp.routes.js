const express = require('express');
const router = express.Router();

const User = require('../models/User');

const { issueOtp, verifyOtp } = require('../services/otp.service');
const { createPurposeToken, verifyPurposeToken } = require('../services/token.service');
const { otpSendLimiter, otpVerifyLimiter } = require('../middleware/otpRateLimit');

// Helper: Mask email for privacy (e.g. s***@acme.com)
function maskEmail(email) {
  if (!email || !email.includes('@')) return email || '';
  const [userPart, domainPart] = email.split('@');
  if (userPart.length <= 1) {
    return `${userPart}***@${domainPart}`;
  }
  return `${userPart[0]}***@${domainPart}`;
}

// ============================================================================
// PASSWORD RESET WITH EMAIL OTP
// ============================================================================

/**
 * Request Password Reset
 * POST /api/auth/password-reset/request
 * ALWAYS returns 200 to prevent email enumeration attacks.
 */
router.post('/password-reset/request', otpSendLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.includes('@')) {
      // Return 200 anyway for consistency
      return res.status(200).json({ message: 'If that account exists, a code has been sent' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });

    if (user) {
      try {
        await issueOtp({
          email: normalizedEmail,
          purpose: 'reset',
          ip: req.ip
        });
      } catch (issueErr) {
        if (issueErr.code === 'COOLDOWN') {
          return res.status(429).json({
            message: issueErr.message,
            retryAfterSeconds: issueErr.retryAfterSeconds
          });
        }
        console.error('Issue reset OTP error:', issueErr);
      }
    }

    return res.status(200).json({
      message: 'If that account exists, a code has been sent',
      email: maskEmail(normalizedEmail)
    });
  } catch (error) {
    console.error('Password reset request error:', error);
    return res.status(200).json({ message: 'If that account exists, a code has been sent' });
  }
});

/**
 * Verify Password Reset Code
 * POST /api/auth/password-reset/verify
 * Returns resetToken on success.
 */
router.post('/password-reset/verify', otpVerifyLimiter, async (req, res) => {
  try {
    const { email, code } = req.body;
    if (!email || !code) {
      return res.status(400).json({ message: 'Email and verification code are required.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    await verifyOtp({
      email: normalizedEmail,
      purpose: 'reset',
      code
    });

    const resetToken = createPurposeToken({ email: normalizedEmail }, 'reset-verify', '15m');

    return res.status(200).json({
      message: 'Code verified successfully',
      resetToken
    });
  } catch (error) {
    console.error('Password reset verify error:', error);
    const status = error.status || 400;
    return res.status(status).json({
      message: error.message || 'Verification failed.'
    });
  }
});

/**
 * Confirm Password Reset
 * POST /api/auth/password-reset/confirm
 */
router.post('/password-reset/confirm', otpVerifyLimiter, async (req, res) => {
  try {
    const { resetToken, newPassword } = req.body;

    if (!resetToken || !newPassword) {
      return res.status(400).json({ message: 'Reset token and new password are required.' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long.' });
    }

    const decoded = verifyPurposeToken(resetToken, 'reset-verify');
    const user = await User.findOne({ email: decoded.email });

    if (!user) {
      return res.status(404).json({ message: 'User account not found.' });
    }

    // Set new password (user pre-save hook will hash it)
    user.password = newPassword;
    await user.save();

    return res.status(200).json({
      message: 'Password updated successfully. You can now sign in with your new password.'
    });
  } catch (error) {
    console.error('Password reset confirm error:', error);
    const status = error.status || 400;
    return res.status(status).json({
      message: error.message || 'Failed to update password.'
    });
  }
});

module.exports = router;
