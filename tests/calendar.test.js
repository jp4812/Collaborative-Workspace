const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const express = require('express');
const { expandEventOccurrences } = require('../services/calendarRecurrence.service');

test('weekly meetings keep local time across daylight saving', () => {
    const dates = expandEventOccurrences({
        _id: 'series', timezone: 'America/New_York', rruleString: 'RRULE:FREQ=WEEKLY;COUNT=2',
        startTime: '2026-03-01T14:00Z', endTime: '2026-03-01T15:00Z'
    }, new Date('2026-03-01'), new Date('2026-04-01'));
    assert.deepEqual(dates.map(d => d.startTime.getUTCHours()), [14, 13]);
});

test('calendar API with isolated local MongoDB', async t => {
    const { spawn } = require('node:child_process');
    const { mkdtempSync, rmSync } = require('node:fs');
    const dir = mkdtempSync(require('node:os').tmpdir() + '/nexus-calendar-');
    const port = 30000 + Math.floor(Math.random() * 20000);
    const db = spawn('mongod', ['--dbpath', dir, '--port', String(port), '--bind_ip', '127.0.0.1', '--nounixsocket']);
    const exited = new Promise(resolve => db.on('exit', resolve));
    let server;
    t.after(async () => {
        server?.close();
        await mongoose.disconnect();
        db.kill();
        await exited;
        rmSync(dir, { recursive: true });
    });
    await new Promise((resolve, reject) => {
        db.on('error', reject);
        db.on('exit', () => reject(new Error('Could not start test mongod')));
        db.stdout.on('data', chunk => { if (chunk.toString().includes('Waiting for connections')) resolve(); });
    });
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/calendar_test');
    process.env.JWT_SECRET = 'calendar-test-only';
    delete process.env.SMTP_HOST;
    const app = express();
    app.use(express.json());
    app.use('/api/calendar', require('../routes/calendarRoutes'));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const id = () => new mongoose.Types.ObjectId();
    const organization = id(), department = id(), workspace = id();
    const users = ['Admin', 'Super Admin', 'Member', 'Member', 'Admin'].map((role, i) => ({
        _id: id(), role, name: 'Person ' + i, email: i + '@example.test', status: 'Active',
        organization: i === 4 ? id() : organization, department: i === 2 ? department : null
    }));
    const [admin, superAdmin, employee, outsider, foreign] = users;
    await mongoose.model('User').collection.insertMany(users);
    await mongoose.model('Organization').collection.insertOne({ _id: organization, orgName: 'Test' });
    await mongoose.model('Department').collection.insertOne({ _id: department, organization, name: 'Product' });
    await mongoose.model('Workspace').collection.insertOne({
        _id: workspace, organization, name: 'Design', members: [employee._id], owner: admin._id
    });
    const token = u => jwt.sign({ id: u._id, organizationId: u.organization, role: 'Admin' }, process.env.JWT_SECRET);
    async function call(user, path, method = 'GET', body, status = 200) {
        const res = await fetch(base + '/api/calendar/' + path, {
            method, body: JSON.stringify(body),
            headers: { Authorization: 'Bearer ' + token(user), 'Content-Type': 'application/json' }
        });
        const data = await res.json().catch(() => ({}));
        assert.equal(res.status, status, method + ' ' + path + ' ' + JSON.stringify(data));
        return data;
    }
    assert.equal((await call(employee, 'options')).users.length, 0);
    assert.equal((await call(outsider, 'options')).workspaces.length, 0);
    assert.equal((await call(outsider, 'options')).departments.length, 0);
    const meeting = {
        title: 'Review', startTime: new Date(Date.now() + 300000), endTime: new Date(Date.now() + 3900000),
        scope: 'workspace', workspaceId: workspace, attendeeIds: [employee._id]
    };
    await call(employee, 'events', 'POST', meeting, 403);
    await call(admin, 'events', 'POST', { ...meeting, attendeeIds: [outsider._id] }, 400);
    await call(admin, 'events', 'POST', { ...meeting, attendeeIds: [foreign._id] }, 400);
    await call(admin, 'events', 'POST', { ...meeting, rruleString: 'FREQ=SECONDLY' }, 400);
    const { event } = await call(superAdmin, 'events', 'POST', meeting, 201);
    const path = 'events/' + event._id;
    assert.equal((await call(employee, 'events?scope=workspace')).events[0].myRsvp, 'Pending');
    assert.equal((await call(outsider, 'events')).events.length, 0);
    assert.equal((await call(foreign, 'events')).events.length, 0);
    await call(foreign, path, 'PATCH', meeting, 404);
    await call(employee, path, 'PATCH', meeting, 403);
    await call(employee, path, 'DELETE', undefined, 403);
    await call(outsider, path + '/rsvp', 'POST', { rsvp: 'Accepted' }, 403);
    for (const rsvp of ['Accepted', 'Tentative', 'Declined', 'Pending']) {
        await call(employee, path + '/rsvp', 'POST', { rsvp });
        assert.equal((await call(employee, 'events?rsvp=' + rsvp)).events.length, 1);
        assert.equal((await call(employee, 'reminders/due')).reminders.length, rsvp === 'Declined' ? 0 : 1);
    }
    const reminder = (await call(employee, 'reminders/due')).reminders[0];
    await call(employee, 'reminders/' + reminder._id + '/dismiss', 'POST');
    await call(admin, path, 'PATCH', { scope: 'department', departmentId: department, title: 'Updated' });
    assert.equal((await call(employee, 'events?scope=department&search=updated')).events.length, 1);
    assert.equal((await call(employee, 'reminders/due')).reminders.length, 0);
    assert.equal((await call(outsider, 'events?scope=department')).events.length, 0);
    await call(superAdmin, path, 'DELETE');
    assert.equal((await call(employee, 'events')).events.length, 0);
    const company = await call(admin, 'events', 'POST', { ...meeting, scope: 'organization' }, 201);
    assert.equal((await call(outsider, 'events?scope=organization')).events.length, 1);
    await call(admin, 'events/' + company.event._id, 'PATCH', { visibility: 'private' });
    assert.equal((await call(outsider, 'events')).events.length, 0);
    await call(superAdmin, 'events/' + company.event._id, 'DELETE', undefined, 404);
    await call(admin, 'events/' + company.event._id, 'DELETE');
    const series = await call(admin, 'events', 'POST', {
        ...meeting, allDay: true, allDayStartDate: '2026-02-12', allDayEndDate: '2026-02-13',
        rruleString: 'RRULE:FREQ=DAILY;COUNT=3'
    }, 201);
    const seriesPath = 'events/' + series.event._id;
    await call(admin, seriesPath + '?editMode=single&occurrenceDate=2026-02-13', 'DELETE');
    const range = 'events?start=2026-02-01&end=2026-03-01';
    assert.deepEqual((await call(employee, range)).events.map(e => e.allDayStartDate), ['2026-02-12', '2026-02-14']);
    await call(admin, seriesPath, 'PATCH', {
        editMode: 'single', occurrenceDate: '2026-02-14', title: 'Moved',
        allDayStartDate: '2026-03-02', allDayEndDate: '2026-03-03'
    });
    const moved = await call(employee, 'events?start=2026-03-02&end=2026-03-03');
    assert.equal(moved.events[0].title, 'Moved');
    assert.equal(moved.events[0].allDayStartDate, '2026-03-02');
    await call(admin, seriesPath + '?editMode=delete', 'DELETE');
    assert.equal(await mongoose.model('CalendarEvent').exists({ _id: series.event._id }), null);
    const task = await mongoose.model('Task').create({
        workspace, title: 'Draft', createdBy: admin._id, assignedTo: employee._id, dueDate: '2026-02-17'
    });
    assert.equal((await call(admin, range)).events[0].canEdit, false);
    assert.equal((await call(outsider, range)).events.length, 0);
    task.dueDate = new Date('2026-02-19');
    await task.save();
    assert.equal((await call(employee, range + '&scope=personal')).events[0].allDayStartDate, '2026-02-19');
    await call(admin, 'holidays/settings', 'PUT', { countryCode: 'US', regionCode: 'CA' });
    await call(admin, 'holidays', 'POST', { title: 'Launch', date: '2026-02-01' }, 201);
    const { holidays } = await call(employee, 'holidays?start=2026-01-01&end=2027-01-01');
    for (const type of ['public', 'regional', 'company']) assert.ok(holidays.some(h => h.holidayType === type && !h.canEdit), type);
    await call(employee, 'holidays', 'POST', {}, 403);
    await call(admin, 'smart-schedule', 'POST', {}, 404);
});
