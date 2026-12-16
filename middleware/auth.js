const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');

async function authenticate(req, res, next) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ message: 'Access denied. No token provided.' });
    }

    const token = authHeader.split(' ')[1];

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET || 'nexus_super_secret_key');
    } catch (error) {
        return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    const userId = decoded.id || decoded._id || decoded.userId;
    const organizationId = decoded.organizationId || null;
    if (!mongoose.isObjectIdOrHexString(userId) ||
        (organizationId && !mongoose.isObjectIdOrHexString(organizationId))) {
        return res.status(401).json({ message: 'Invalid account.' });
    }

    // A signed token can outlive a rename, a role change or removal from the organization.
    const caller = await User.findOne(
        { _id: userId, organization: organizationId, status: 'Active' },
        'name role department organization'
    ).lean();
    if (!caller) return res.status(403).json({ message: 'An active account is required.' });

    const id = String(caller._id);
    req.user = {
        id, _id: id, name: caller.name, role: caller.role,
        organizationId: caller.organization ? String(caller.organization) : null
    };
    req.caller = { _id: caller._id, name: caller.name, role: caller.role, department: caller.department };
    next();
}

function authorizeRoles(...allowedRoles) {
    const roles = allowedRoles.flat();
    return function (req, res, next) {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({ message: 'Access forbidden: Insufficient permissions.' });
        }
        next();
    };
}

module.exports = {
    authenticate,
    authorizeRoles
};
