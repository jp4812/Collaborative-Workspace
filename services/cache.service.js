const { getRedis } = require('../config/redis');
const { createHash } = require('node:crypto');

const TTL = 300;
const allModules = ['dashboard', 'analytics', 'workspaces', 'team', 'calendar', 'holidays'];
const affectedModules = {
    task: ['dashboard', 'analytics', 'team', 'calendar'],
    workspace: ['dashboard', 'analytics', 'workspaces', 'team', 'calendar'],
    department: ['dashboard', 'analytics', 'team', 'calendar'],
    invitation: ['dashboard'],
    event: ['calendar'],
    holiday: ['holidays', 'calendar'],
    member: allModules
};

// Don't refill a cache from a read that started before a write.
let revision = 0;
const pendingInvalidations = new Set();

function cacheKey(moduleName, user, filters = {}) {
    const name = user.name.normalize('NFKC').trim().toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'user';
    const base = `${moduleName}:${user.organizationId}:${name}:${user.id}`;
    const params = new URLSearchParams();
    for (const field of Object.keys(filters).sort()) {
        const value = filters[field];
        if (value === '' || value == null) continue;
        // Search boxes can contain email addresses or private calendar text.
        if (field === 'search') params.set(field, createHash('sha256').update(value).digest('hex'));
        else params.set(field, value);
    }
    return params.size ? base + ':' + params.toString() : base;
}

// A connected but unresponsive Redis server must not stall an API request.
async function withTimeout(command) {
    let timer;
    try {
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Redis timeout')), 500);
        });
        return await Promise.race([command, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function readCache(moduleName, user, filters) {
    const redis = getRedis();
    if (!redis || !user.organizationId || !user.name || !user.id) return {};
    if (Object.values(filters || {}).some(Array.isArray)) return {};

    // A write may have succeeded in MongoDB during a Redis outage.
    if (pendingInvalidations.has(user.organizationId)) {
        await invalidateCache(user.organizationId, 'member');
        if (pendingInvalidations.has(user.organizationId)) return {};
    }

    const key = cacheKey(moduleName, user, filters);
    const entry = { key, revision };
    let value;
    try {
        value = await withTimeout(redis.get(key));
    } catch {
        console.warn('Cache read failed. Using MongoDB.', moduleName);
        return {};
    }
    if (value !== null && entry.revision === revision) {
        try {
            entry.data = JSON.parse(value);
            console.log('Cache Hit', moduleName);
            return entry;
        } catch {
            // Replace malformed JSON on the next successful database read.
        }
    }
    console.log('Cache Miss', moduleName);
    return entry;
}

async function writeCache(entry, data) {
    const redis = getRedis();
    if (!redis || !entry.key || entry.revision !== revision) return;
    try {
        const json = JSON.stringify(data);
        // Never persist credential fields or links containing access tokens.
        if (/"(password|token|tokenHash|accessToken|refreshToken|otp|otpSecret|secret)"\s*:|[?&](token|access_token|signature|x-amz-signature)=/i.test(json)) return;
        await withTimeout(redis.setEx(entry.key, TTL, json));
    } catch {
        console.warn('Cache write failed. Returning MongoDB data.');
    }
}

async function invalidateCache(organizationId, change) {
    if (!organizationId || !process.env.REDIS_URL) return;
    const orgId = String(organizationId);
    const redis = getRedis();
    revision++;
    if (!redis) {
        pendingInvalidations.add(orgId);
        return;
    }

    // Match the organization, not a username. This covers all members,
    // previous names, pages and filters without blocking Redis with KEYS.
    const modules = affectedModules[change];
    try {
        let cursor = '0';
        do {
            const page = await withTimeout(redis.scan(cursor, { MATCH: `*:${orgId}:*`, COUNT: 100 }));
            cursor = page.cursor;
            const keys = page.keys.filter(key => {
                const [moduleName, organization] = key.split(':');
                return organization === orgId && modules.includes(moduleName);
            });
            if (keys.length) await withTimeout(redis.del(keys));
        } while (cursor !== '0');
        if (modules === allModules) pendingInvalidations.delete(orgId);
        console.log('Cache Invalidated', change);
    } catch {
        pendingInvalidations.add(orgId);
        console.warn('Cache invalidation failed. Bypassing cached data.');
    }
}

module.exports = { cacheKey, readCache, writeCache, invalidateCache };
