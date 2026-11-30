const TeamActivity = require('../models/TeamActivity');

/**
 * Record a backend-verified team activity event. Never fails the primary request.
 */
async function logTeamActivity({
    organization,
    actor,
    eventType,
    targetType = 'User',
    targetId = null,
    targetLabel = '',
    department = null,
    workspace = null,
    summary,
    visibility = 'all',
    metadata = {}
}) {
    if (!organization || !actor || !eventType || !summary) return null;
    try {
        return await TeamActivity.create({
            organization,
            actor,
            eventType,
            targetType,
            targetId,
            targetLabel,
            department,
            workspace,
            summary,
            visibility,
            metadata
        });
    } catch (err) {
        console.error('TeamActivity log error:', err.message);
        return null;
    }
}

module.exports = { logTeamActivity };
