// Nexus Analytics Engine
const token = localStorage.getItem('token');
const user = JSON.parse(localStorage.getItem('user') || '{}');

// Auth Guard
if (!token) {
    window.location.href = '/signin.html';
}

// RBAC Guard: Analytics is accessible to Corporate Administrators ONLY
if (user.role !== 'Admin') {
    window.location.href = '/dashboard.html';
}

// User Profile Setup
document.getElementById('userName').textContent = user.name || user.email || 'User';
const roleBadge = document.getElementById('userRoleBadge');
roleBadge.textContent = user.role || 'Member';
if (user.role === 'Admin') {
    roleBadge.className = 'badge badge-purple';
} else {
    roleBadge.className = 'badge badge-emerald';
}

// Logout
document.getElementById('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/signin.html';
});

// Chart instances store
let charts = {
    status: null,
    workload: null,
    priority: null,
    velocity: null
};

let allWorkspaces = [];
let allTasks = [];
let unavailableWorkspaces = new Set();
let reportReady = false;
const workspaceFilter = document.getElementById('workspaceFilter');
const refreshButton = document.getElementById('refreshBtn');
const results = document.getElementById('analyticsResults');
const chartGrid = document.getElementById('analyticsCharts');

function announceAnalytics(message = '', isError = false) {
    const notice = document.getElementById('analyticsState');
    notice.textContent = message;
    notice.dataset.kind = isError ? 'error' : 'status';
    notice.classList.toggle('hidden', !message);
}

async function reportRequest(url) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (res.status === 401) location.replace('/signin.html');
    if (!res.ok) throw new Error(`Report request returned HTTP ${res.status}`);
    return res.json();
}

async function loadAnalytics() {
    if (user.role !== 'Admin' || !token) return;
    const previousScope = workspaceFilter.value;
    reportReady = false;
    refreshButton.disabled = true;
    workspaceFilter.disabled = true;
    results.classList.add('hidden');
    announceAnalytics('Loading workspace analytics…');
    try {
        const data = await reportRequest('/api/workspaces');
        allWorkspaces = Array.isArray(data) ? data : data.workspaces || [];
        workspaceFilter.replaceChildren(new Option('All accessible workspaces', 'ALL'));
        for (const workspace of allWorkspaces) workspaceFilter.add(new Option(workspace.name, workspace._id));
        if (allWorkspaces.some(workspace => workspace._id === previousScope)) workspaceFilter.value = previousScope;
        allTasks = [];
        unavailableWorkspaces = new Set();
        for (let offset = 0; offset < allWorkspaces.length; offset += 4) {
            const batch = allWorkspaces.slice(offset, offset + 4);
            const entries = await Promise.allSettled(batch.map(workspace => reportRequest(`/api/tasks/workspace/${workspace._id}`)));
            entries.forEach((entry, index) => {
                const workspace = batch[index];
                if (entry.status === 'rejected') {
                    unavailableWorkspaces.add(workspace._id);
                    return;
                }
                const data = entry.value;
                const tasks = Array.isArray(data) ? data : data.tasks || [];
                for (const task of tasks) allTasks.push({ ...task, workspaceMeta: { id: workspace._id, name: workspace.name } });
            });
        }
        reportReady = true;
        applyWorkspaceFilter();
    } catch (error) {
        console.error('Failed to load analytics:', error);
        announceAnalytics('Workspace analytics couldn’t load. Select Refresh to retry.', true);
    } finally {
        refreshButton.disabled = false;
        workspaceFilter.disabled = false;
        hideLoader();
    }
}

workspaceFilter.addEventListener('change', applyWorkspaceFilter);
refreshButton.addEventListener('click', loadAnalytics);
loadAnalytics();

function applyWorkspaceFilter() {
    if (!reportReady) return;
    const scope = workspaceFilter.value;
    const all = scope === 'ALL';
    const failed = all ? unavailableWorkspaces.size : Number(unavailableWorkspaces.has(scope));
    const scopeSize = all ? allWorkspaces.length : 1;
    const unavailable = failed > 0 && failed === scopeSize;
    results.classList.toggle('hidden', unavailable || scopeSize === 0);
    if (unavailable) {
        announceAnalytics('Data couldn’t load for this scope. Select Refresh to retry.', true);
        return;
    }
    if (scopeSize === 0) {
        announceAnalytics('No accessible workspaces to report on yet.');
        return;
    }
    const tasks = all ? allTasks : allTasks.filter(task => task.workspaceMeta.id === scope);
    chartGrid.classList.toggle('hidden', !tasks.length);
    const notices = [];
    if (failed) notices.push(`Partial results. ${failed} ${failed === 1 ? 'workspace couldn’t' : 'workspaces couldn’t'} load. Select Refresh to retry.`);
    if (!tasks.length && !failed) notices.push('No tasks recorded in this scope yet.');
    if (tasks.length && typeof Chart === 'undefined') notices.push('Charts couldn’t load. Task summaries and tables are available.');
    announceAnalytics(notices.join(' '), Boolean(failed || (tasks.length && typeof Chart === 'undefined')));
    renderKPICards(tasks);
    if (tasks.length) {
        renderChartSummaries(tasks);
        if (typeof Chart !== 'undefined') {
            Chart.defaults.animation = matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 180 };
            renderCharts(tasks);
        }
        renderTables(tasks);
    }
}

function renderChartSummaries(tasks) {
    const summarize = (field, values) => values.map(value => `${value}: ${tasks.filter(task => task[field] === value).length}`).join(' · ');
    document.getElementById('statusSummary').textContent = summarize('status', ['To Do', 'In Progress', 'Completed']);
    document.getElementById('prioritySummary').textContent = summarize('priority', ['High', 'Medium', 'Low']);
    const people = countByAssignee(tasks);
    document.getElementById('workloadSummary').textContent = `Assignments across ${people.filter(person => person.id !== null).length} teammates. See completion by assignee below.`;
    document.getElementById('velocitySummary').textContent = 'Completed tasks are grouped by last update. The date can reflect an edit after completion.';
}

function countByAssignee(tasks) {
    const members = new Map();
    for (const task of tasks) {
        const id = task.assignedTo?._id || null;
        if (!members.has(id)) members.set(id, {
            id, name: task.assignedTo?.name || task.assignedTo?.email || 'Unassigned',
            todo: 0, inProgress: 0, completed: 0, total: 0
        });
        const record = members.get(id);
        record.total++;
        if (task.status === 'Completed') record.completed++;
        if (task.status === 'In Progress') record.inProgress++;
        if (task.status === 'To Do') record.todo++;
    }
    return [...members.values()];
}

// 4. Render Top KPI Summary Cards
function renderKPICards(tasks) {
    const total = tasks.length;
    const completed = tasks.filter(t => t.status === 'Completed').length;
    const inProgress = tasks.filter(t => t.status === 'In Progress').length;
    const highPriorityOpen = tasks.filter(t => t.priority === 'High' && t.status !== 'Completed').length;

    const rate = total > 0 ? Math.round((completed / total) * 100) : 0;

    document.getElementById('kpiTotalTasks').textContent = total;
    document.getElementById('kpiCompletionRate').textContent = `${rate}%`;
    document.getElementById('kpiCompletionCount').textContent = `(${completed} of ${total})`;
    document.getElementById('kpiProgressBar').style.width = `${rate}%`;
    document.getElementById('kpiInProgress').textContent = inProgress;
    document.getElementById('kpiHighPriority').textContent = highPriorityOpen;
    document.getElementById('criticalBadge').textContent = `${highPriorityOpen} Open`;
}

// 5. Render 4 Chart.js Charts
function renderCharts(tasks) {
    renderStatusChart(tasks);
    renderWorkloadChart(tasks);
    renderPriorityChart(tasks);
    renderVelocityChart(tasks);
}

// Chart 1: Status Distribution (Doughnut)
function renderStatusChart(tasks) {
    const ctx = document.getElementById('statusChart').getContext('2d');
    if (charts.status) charts.status.destroy();

    const todoCount = tasks.filter(t => t.status === 'To Do').length;
    const inProgCount = tasks.filter(t => t.status === 'In Progress').length;
    const completedCount = tasks.filter(t => t.status === 'Completed').length;

    charts.status = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: ['To Do', 'In Progress', 'Completed'],
            datasets: [{
                data: [todoCount, inProgCount, completedCount],
                backgroundColor: ['#cac6fb', '#3b2fd9', '#2de0c4'],
                borderWidth: 2,
                borderColor: '#ffffff',
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { boxWidth: 12, font: { family: 'Inter', size: 12 } }
                }
            },
            cutout: '68%'
        }
    });
}

// Chart 2: Workload by Team Member (Horizontal Bar)
function renderWorkloadChart(tasks) {
    const ctx = document.getElementById('workloadChart').getContext('2d');
    if (charts.workload) charts.workload.destroy();

    const members = countByAssignee(tasks);
    const todoData = members.map(member => member.todo);
    const inprogData = members.map(member => member.inProgress);
    const completedData = members.map(member => member.completed);

    charts.workload = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: members.map(member => member.name),
            datasets: [
                {
                    label: 'Completed',
                    data: completedData,
                    backgroundColor: '#2de0c4',
                    borderRadius: 4
                },
                {
                    label: 'In Progress',
                    data: inprogData,
                    backgroundColor: '#3b2fd9',
                    borderRadius: 4
                },
                {
                    label: 'To Do',
                    data: todoData,
                    backgroundColor: '#cac6fb',
                    borderRadius: 4
                }
            ]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { stacked: true, grid: { color: '#e4e2ef' }, ticks: { precision: 0 } },
                y: { stacked: true, grid: { display: false } }
            },
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }
            }
        }
    });
}

// Chart 3: Priority Hierarchy (Bar)
function renderPriorityChart(tasks) {
    const ctx = document.getElementById('priorityChart').getContext('2d');
    if (charts.priority) charts.priority.destroy();

    const high = tasks.filter(t => t.priority === 'High').length;
    const med = tasks.filter(t => t.priority === 'Medium').length;
    const low = tasks.filter(t => t.priority === 'Low').length;

    charts.priority = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: ['High Priority', 'Medium Priority', 'Low Priority'],
            datasets: [{
                label: 'Tasks Count',
                data: [high, med, low],
                backgroundColor: ['#ef4444', '#f59e0b', '#7d72f0'],
                borderRadius: 6,
                maxBarThickness: 45
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: '#f1f5f9' }, ticks: { stepSize: 1 } },
                x: { grid: { display: false } }
            }
        }
    });
}

// Chart 4: Velocity Trend (Line)
function renderVelocityChart(tasks) {
    const ctx = document.getElementById('velocityChart').getContext('2d');
    if (charts.velocity) charts.velocity.destroy();

    const localDateKey = date => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    // Use the same local calendar dates for labels and grouping.
    const days = [];
    const dateKeys = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const dateKey = localDateKey(d);
        dateKeys.push(dateKey);
        days.push(d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    }

    const createdCounts = new Array(7).fill(0);
    const completedCounts = new Array(7).fill(0);

    tasks.forEach(t => {
        if (t.createdAt) {
            const cDate = localDateKey(new Date(t.createdAt));
            const idx = dateKeys.indexOf(cDate);
            if (idx !== -1) createdCounts[idx]++;
        }
        if (t.status === 'Completed' && t.updatedAt) {
            const uDate = localDateKey(new Date(t.updatedAt));
            const idx = dateKeys.indexOf(uDate);
            if (idx !== -1) completedCounts[idx]++;
        }
    });

    charts.velocity = new Chart(ctx, {
        type: 'line',
        data: {
            labels: days,
            datasets: [
                {
                    label: 'Tasks Created',
                    data: createdCounts,
                    borderColor: '#3b2fd9',
                    backgroundColor: 'rgba(59, 47, 217, 0.1)',
                    fill: true,
                    tension: 0.35,
                    borderWidth: 2,
                    pointRadius: 3
                },
                {
                    label: 'Completed tasks by last update',
                    data: completedCounts,
                    borderColor: '#2de0c4',
                    backgroundColor: 'rgba(45, 224, 196, 0.15)',
                    fill: true,
                    tension: 0.35,
                    borderWidth: 2,
                    pointRadius: 3
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } }
            },
            scales: {
                y: { beginAtZero: true, grid: { color: '#f1f5f9' }, ticks: { stepSize: 1 } },
                x: { grid: { display: false } }
            }
        }
    });
}

function renderTables(tasks) {
    const criticalBody = document.getElementById('criticalTasksBody');
    criticalBody.replaceChildren();
    const leaderboardBody = document.getElementById('leaderboardBody');
    leaderboardBody.replaceChildren();

    const critical = tasks.filter(task => task.priority === 'High' && task.status !== 'Completed');
    for (const task of critical) {
        const row = criticalBody.insertRow();
        row.insertCell().textContent = task.title;
        row.insertCell().textContent = task.workspaceMeta?.name || 'Workspace';
        row.insertCell().textContent = task.assignedTo?.name || task.assignedTo?.email || 'Unassigned';
        row.insertCell().textContent = task.status;
    }
    if (!critical.length) {
        const cell = criticalBody.insertRow().insertCell();
        cell.colSpan = 4;
        cell.textContent = 'No high-priority open tasks in the loaded results.';
    }
    for (const member of countByAssignee(tasks).sort((a, b) => b.completed - a.completed)) {
        const row = leaderboardBody.insertRow();
        row.insertCell().textContent = member.name;
        row.insertCell().textContent = member.total;
        row.insertCell().textContent = member.completed;
        row.insertCell().textContent = `${Math.round(member.completed / member.total * 100)}%`;
    }
}
