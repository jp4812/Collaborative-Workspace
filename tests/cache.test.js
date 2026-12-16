const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const express = require('express');
const { connectRedis } = require('../config/redis');
const { cacheKey, readCache, writeCache, invalidateCache } = require('../services/cache.service');

test('keys normalize names and distinguish filters without depending on their order', () => {
    const user = { name: '  Jemil : Patel * ', id: '101', organizationId: 'org123' };
    assert.equal(cacheKey('workspaces', user), 'workspaces:org123:jemil-patel:101');
    const filters = { search: 'abc&page=1', page: 2 };
    assert.match(cacheKey('team', user, filters), /^team:org123:jemil-patel:101:page=2&search=[a-f0-9]{64}$/);
    assert.notEqual(cacheKey('team', user, filters), cacheKey('team', user, { search: 'abc', page: 2 }));
    assert.equal(cacheKey('team', user, { page: 2, search: filters.search }), cacheKey('team', user, filters));
});

test('an unset Redis URL disables caching', async () => {
    delete process.env.REDIS_URL;
    assert.equal(connectRedis(), undefined);
    assert.deepEqual(await readCache('team', {}), {});
    await writeCache({}, { members: [] });
});

// Start temporary databases on loopback only. Never use application data or .env.
async function startDatabase(t, command, args, ready) {
    const child = spawn(command, args);
    const closed = new Promise(resolve => child.once('close', resolve));
    t.after(async () => {
        child.kill();
        await closed;
    });
    await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', () => reject(new Error(command + ' exited during startup')));
        child.stdout.on('data', chunk => {
            if (chunk.toString().includes(ready)) resolve();
        });
    });
}

const hasRedis = spawnSync('redis-server', ['--version']).status === 0;
test('cache-aside API with isolated MongoDB and Redis', {
    skip: hasRedis ? false : 'Install redis-server to run Redis integration tests',
    timeout: 60000
}, async t => {
    const dir = mkdtempSync(tmpdir() + '/nexus-cache-');
    const port = 20000 + Math.floor(Math.random() * 9000);
    const redisPort = port + 30000;
    let server, redis;
    t.after(async () => {
        server?.close();
        if (redis?.isOpen) redis.destroy();
        await mongoose.disconnect();
    });
    await startDatabase(t, 'mongod', ['--bind_ip', '127.0.0.1', '--port', String(port),
        '--dbpath', dir, '--nounixsocket'], 'Waiting for connections');
    await startDatabase(t, 'redis-server', ['--bind', '127.0.0.1', '--port', String(redisPort),
        '--dir', dir, '--save', '', '--appendonly', 'no'], 'Ready to accept connections');
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/cache_test');
    process.env.JWT_SECRET = 'test-users-only';
    delete process.env.SMTP_HOST;
    process.env.REDIS_URL = 'redis://127.0.0.1:' + redisPort;
    redis = connectRedis();
    await once(redis, 'ready');

    const app = express();
    app.use(express.json());
    app.use('/workspaces', require('../routes/workspaceRoutes'));
    app.use('/tasks', require('../routes/taskRoutes'));
    app.use('/team', require('../routes/teamRoutes'));
    app.use('/calendar', require('../routes/calendarRoutes'));
    app.use('/departments', require('../routes/departmentRoutes'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const id = () => new mongoose.Types.ObjectId();
    const organization = id(), workspace = id();
    const users = ['Admin', 'Member', 'Member', 'Admin'].map((role, i) => ({
        _id: id(), role, name: 'Person ' + i, email: i + '@example.test', status: 'Active',
        organization: i === 3 ? id() : organization, password: 'never-cache', otpEnabled: true
    }));
    const [admin, member, outsider, foreign] = users;
    const User = mongoose.model('User');
    const Workspace = mongoose.model('Workspace');
    const Task = mongoose.model('Task');
    await User.collection.insertMany(users);
    await mongoose.model('Organization').collection.insertOne({ _id: organization, orgName: 'Test' });
    await Workspace.create({ _id: workspace, organization, name: 'Board', owner: admin._id, members: [member._id] });

    async function call(user, path, method = 'GET', body, status = 200) {
        const headers = { 'Content-Type': 'application/json' };
        // Deliberately stale claims. Access and keys must use the current MongoDB user.
        if (user) headers.Authorization = 'Bearer ' + jwt.sign({
            id: user._id, organizationId: user.organization, role: 'Admin', name: 'Old name'
        }, process.env.JWT_SECRET);
        const res = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
        const data = await res.json();
        assert.equal(res.status, status, method + ' ' + path + ' ' + JSON.stringify(data));
        return data;
    }
    const board = '/tasks/workspace/' + workspace;
    const range = '?start=2026-01-01&end=2026-02-01';
    const events = '/calendar/events' + range;
    const holidays = '/calendar/holidays' + range;
    const dashboardKey = 'dashboard:' + organization + ':person-1:' + member._id;
    const boardKey = 'analytics:' + organization + ':person-1:' + member._id + ':workspaceId=' + workspace;
    const workspaceKey = 'workspaces:' + organization + ':person-1:' + member._id;

    await t.test('cold and warm reads, 300 second expiry and real access checks', async () => {
        await call(null, board, 'GET', undefined, 401);
        await call(outsider, board, 'GET', undefined, 403);
        await call(foreign, board, 'GET', undefined, 404);
        await call(member, '/team/workload', 'GET', undefined, 403);
        const stats = await call(member, '/team/overview?name=spoof&organizationId=bogus');
        assert.equal(stats.totalMembers, 3);
        assert.deepEqual(JSON.parse(await redis.get(dashboardKey)), stats);
        const workspaces = await call(member, '/workspaces');
        assert.deepEqual(await call(member, '/workspaces'), workspaces);
        const find = t.mock.method(Task, 'find');
        const first = await call(member, board);
        assert.deepEqual(first, { tasks: [] });
        assert.deepEqual(await call(member, board), first);
        assert.equal(find.mock.callCount(), 1);
        for (const key of [dashboardKey, workspaceKey, boardKey]) {
            const ttl = await redis.ttl(key);
            assert.ok(ttl > 295 && ttl <= 300, key + ' TTL ' + ttl);
        }
        await redis.setEx(boardKey, 300, 'invalid JSON');
        assert.deepEqual(await call(member, board), first);
        assert.equal(find.mock.callCount(), 2);
        find.mock.restore();
    });

    await t.test('directory filters and paging stay separate and exclude credentials', async () => {
        const a = await call(member, '/team/members?page=1&limit=1');
        const b = await call(member, '/team/members?page=2&limit=1');
        assert.notEqual(a.members[0]._id, b.members[0]._id);
        assert.deepEqual(await call(member, '/team/members?limit=1&page=1'), a);
        assert.equal((await call(member, '/team/members?role=Admin')).total, 1);
        assert.equal((await call(member, '/team/members?search=person%202')).total, 1);
        assert.doesNotMatch(JSON.stringify(a), /password|otpEnabled|never-cache/);
        assert.equal((await call(foreign, '/team/overview')).totalMembers, 1);
    });

    await t.test('task writes refresh other users, workload, calendar and all directory pages', async () => {
        await call(member, events);
        await call(admin, '/team/workload');
        const task = await call(admin, '/tasks', 'POST', {
            title: 'Draft', workspace, assignedTo: member._id, dueDate: '2026-01-09'
        }, 201);
        assert.equal(await redis.exists(boardKey), 0);
        assert.equal(await redis.exists(workspaceKey), 1);
        assert.equal(await redis.exists('dashboard:' + foreign.organization + ':person-3:' + foreign._id), 1);
        assert.equal((await redis.scan('0', { MATCH: 'team:' + organization + ':*', COUNT: 100 })).keys.length, 0);
        assert.equal((await call(member, board)).tasks[0].title, 'Draft');
        assert.equal((await call(member, events)).events[0].title, 'Draft');
        assert.equal((await call(member, events + '&includeTasks=false')).events.length, 0);
        assert.equal((await call(admin, '/team/workload?employee=' + member._id)).workload[0].totalActive, 1);
        await call(member, '/tasks/' + task._id + '/status', 'PATCH', { status: 'Completed' });
        assert.equal((await call(admin, '/team/workload?employee=' + member._id)).workload[0].totalActive, 0);
        await call(admin, '/tasks/' + task._id, 'PUT', { title: 'Review' });
        assert.equal((await call(member, board)).tasks[0].title, 'Review');
        await call(admin, '/tasks/' + task._id, 'DELETE');
        assert.deepEqual(await call(member, board), { tasks: [] });
    });

    await t.test('workspace changes and renames clear affected users and obsolete name keys', async () => {
        assert.equal((await call(outsider, '/workspaces')).workspaces.length, 0);
        await call(admin, '/workspaces/' + workspace + '/members', 'POST', { email: outsider.email });
        assert.equal((await call(outsider, '/workspaces')).workspaces.length, 1);
        await call(member, '/team/overview');
        await call(admin, '/workspaces');
        await call(admin, '/team/members/' + member._id, 'PATCH', { name: 'New Name' });
        assert.equal(await redis.exists(dashboardKey), 0);
        await call(member, '/team/overview');
        assert.equal(await redis.exists('dashboard:' + organization + ':new-name:' + member._id), 1);
        assert.equal((await call(admin, '/workspaces')).workspaces[0].members[0].name, 'New Name');
        await call(admin, '/departments', 'POST', { name: 'Engineering' }, 201);
        assert.equal((await call(member, '/team/overview')).totalDepartments, 1);
    });

    await t.test('event visibility, RSVP, holiday settings and date filters', async () => {
        assert.deepEqual(await call(member, events), { events: [] });
        const { event } = await call(admin, '/calendar/events', 'POST', {
            title: 'Review', startTime: '2026-01-10T09:00Z', endTime: '2026-01-10T10:00Z',
            scope: 'workspace', workspaceId: workspace, attendeeIds: [member._id]
        }, 201);
        const meeting = await call(member, events);
        assert.equal(meeting.events[0].myRsvp, 'Pending');
        assert.deepEqual(await call(member, events), meeting);
        assert.equal((await call(member, events + '&search=missing')).events.length, 0);
        const path = '/calendar/events/' + event._id;
        await call(member, path + '/rsvp', 'POST', { rsvp: 'Accepted' });
        assert.equal((await call(member, events)).events[0].myRsvp, 'Accepted');
        await call(admin, path, 'PATCH', { visibility: 'private', meetingLink: 'https://example.test/?token=secret' });
        assert.equal((await call(outsider, events)).events.length, 0);
        assert.equal((await call(member, events)).events.length, 1);
        const privateKeys = await redis.scan('0', { MATCH: 'calendar:' + organization + ':new-name:*', COUNT: 100 });
        assert.deepEqual(privateKeys.keys, []);
        await call(admin, path, 'DELETE');
        assert.equal((await call(member, events)).events.length, 0);
        assert.equal((await call(member, holidays)).holidays.length, 0);
        await call(admin, '/calendar/holidays/settings', 'PUT', { countryCode: 'US' });
        const list = await call(member, holidays);
        assert.ok(list.holidays.some(h => h.holidayType === 'public'));
        assert.deepEqual(await call(member, holidays), list);
        const { holiday } = await call(admin, '/calendar/holidays', 'POST', { date: '2026-01-14', title: 'Launch' }, 201);
        const check = '/calendar/holidays/check?date=2026-01-14';
        assert.ok((await call(member, check)).holidays.some(h => h.title === 'Launch'));
        await call(admin, '/calendar/holidays/' + holiday._id, 'DELETE');
        assert.ok(!(await call(member, check)).holidays.some(h => h.title === 'Launch'));
    });

    await t.test('a cached report cannot bypass a demotion or a revoked membership', async () => {
        await call(admin, '/team/workload');
        await User.updateOne({ _id: admin._id }, { role: 'Member' });
        await call(admin, '/team/workload', 'GET', undefined, 403);
        await User.updateOne({ _id: admin._id }, { role: 'Admin' });
        assert.equal((await call(outsider, '/workspaces')).workspaces.length, 1);
        await Workspace.updateOne({ _id: workspace }, { $pull: { members: outsider._id } });
        assert.equal((await call(outsider, '/workspaces')).workspaces.length, 0);
    });

    await t.test('Redis errors leave MongoDB responses intact and secrets stay out of Redis', async t => {
        const context = { id: String(member._id), name: 'New Name', organizationId: String(organization) };
        const entry = await readCache('team', context);
        await writeCache(entry, { members: [{ token: 'sensitive' }] });
        assert.equal(await redis.get(entry.key), null);
        const fail = async () => { throw new Error('Redis unavailable'); };
        t.mock.method(redis, 'get', fail, { times: 1 });
        assert.equal((await call(member, '/team/overview')).totalMembers, 3);
        t.mock.method(redis, 'setEx', fail, { times: 1 });
        assert.equal((await call(member, '/team/members?limit=2')).members.length, 2);
        await call(member, '/team/overview');
        t.mock.method(redis, 'scan', fail, { times: 1 });
        await call(admin, '/departments', 'POST', { name: 'Sales' }, 201);
        assert.equal((await call(member, '/team/overview')).totalDepartments, 2);
    });

    await t.test('disconnect and writes racing a read', async () => {
        const context = { id: String(member._id), name: 'New Name', organizationId: String(organization) };
        const stale = await readCache('team', context);
        await invalidateCache(organization, 'member');
        await writeCache(stale, { members: ['stale'] });
        assert.equal(await redis.get(stale.key), null);
        await call(member, board);
        redis.destroy();
        await call(admin, '/tasks', 'POST', { title: 'During outage', workspace }, 201);
        assert.equal((await call(member, board)).tasks[0].title, 'During outage');
        await redis.connect();
        assert.equal((await call(member, board)).tasks[0].title, 'During outage');
        await Workspace.updateOne({ _id: workspace }, { $pull: { members: member._id } });
        await call(member, board, 'GET', undefined, 403);
        await User.updateOne({ _id: member._id }, { status: 'Deactivated' });
        await call(member, '/workspaces', 'GET', undefined, 403);
    });
});
