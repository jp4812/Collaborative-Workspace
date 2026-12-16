const { createClient } = require('redis');

let client;

function connectRedis() {
    if (!process.env.REDIS_URL || client) return client;

    try {
        client = createClient({
            url: process.env.REDIS_URL,
            disableOfflineQueue: true,
            socket: {
                connectTimeout: 1500,
                reconnectStrategy: retries => Math.min(500 * (retries + 1), 10000)
            }
        });

        let warned = false;
        client.on('error', () => {
            if (!warned) console.warn('Redis unavailable. Using MongoDB.');
            warned = true;
        });
        client.on('ready', () => {
            warned = false;
            console.log('Redis cache connected.');
        });
        // MongoDB can serve requests while Redis connects or retries.
        client.connect().catch(() => console.warn('Redis connection failed. Using MongoDB.'));
    } catch {
        console.warn('Invalid Redis configuration. Using MongoDB.');
    }
    return client;
}

function getRedis() {
    return client?.isReady ? client : null;
}

module.exports = { connectRedis, getRedis };
