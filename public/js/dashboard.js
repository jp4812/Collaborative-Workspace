const token = localStorage.getItem('token');
const user = JSON.parse(localStorage.getItem('user') || '{}');
let activeWorkspaceId = null;
let currentTasksCache = [];
let currentWorkspaceObject = null;
let workspaceCount = null;
let taskRequest = 0;
let tasksReady = false;
let view = localStorage.getItem('nexus.taskView') === 'list' ? 'list' : 'board';
let draggedTaskId = null;
const pendingMoves = new Set();
const workspaceList = document.getElementById('workspaceList');
const assignedFilter = document.getElementById('assignedFilter');
const laneIds = { 'To Do': 'todo', 'In Progress': 'inprogress', Completed: 'completed' };

if (!token) {
    window.location.href = '/signin.html';
}

// User Profile & Role Setup
document.getElementById('userName').textContent = user.name || user.email || 'User';
const roleBadge = document.getElementById('userRoleBadge');
roleBadge.textContent = user.role || 'Member';

const isAdmin = user.role === 'Admin';

if (isAdmin) {
    roleBadge.className = 'badge badge-purple';
    document.getElementById('toggleWorkspaceForm').classList.remove('hidden');
} else {
    roleBadge.className = 'badge badge-emerald';
}

// Logout Handler
document.getElementById('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/signin.html';
});

const firstName = (user.name || '').trim().split(/\s+/)[0];
document.getElementById('dashboardHeading').textContent = firstName ? `Welcome, ${firstName}` : 'Welcome back';
document.getElementById('overviewDate').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
document.getElementById('overviewTaskLabel').textContent = isAdmin ? 'Workspace tasks' : 'My workspace tasks';

function setWorkspaceEmpty(title, description, showRetry = false) {
    document.getElementById('workspaceEmptyTitle').textContent = title;
    document.getElementById('workspaceEmptyText').textContent = description;
    document.getElementById('retryWorkspaces').classList.toggle('hidden', !showRetry);
    document.getElementById('workspaceEmpty').classList.remove('hidden');
    document.getElementById('boardTools').classList.add('hidden');
    document.getElementById('taskView').classList.add('hidden');
    document.getElementById('noTasks').classList.add('hidden');
}

function reportTaskState(message = '', isError = false, retry = false) {
    const notice = document.getElementById('taskFeedback');
    notice.textContent = message;
    notice.dataset.kind = isError ? 'error' : 'status';
    if (retry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Retry';
        button.addEventListener('click', () => fetchTasks(activeWorkspaceId));
        notice.append(' ', button);
    }
    notice.classList.toggle('hidden', !message);
}

function updateOverview() {
    const personalTasks = currentTasksCache.filter(task => assigneeId(task) === (user.id || user._id));
    const tasks = isAdmin ? currentTasksCache : personalTasks;
    document.getElementById('overviewWorkspaces').textContent = workspaceCount ?? '—';
    document.getElementById('overviewTotal').textContent = tasksReady ? tasks.length : '—';
    document.getElementById('overviewProgress').textContent = tasksReady ? tasks.filter(task => task.status === 'In Progress').length : '—';
    document.getElementById('overviewDone').textContent = tasksReady ? tasks.filter(task => task.status === 'Completed').length : '—';
    const context = document.getElementById('overviewSummary');
    if (currentWorkspaceObject) {
        const name = currentWorkspaceObject.name;
        const members = new Set([currentWorkspaceObject.owner, ...(currentWorkspaceObject.members || [])].filter(Boolean).map(member => member._id || member));
        context.textContent = isAdmin ? `${name} · ${members.size} ${members.size === 1 ? 'member' : 'members'}` : `Your assignments in ${name}`;
    } else {
        context.textContent = workspaceCount === 0 ? 'No workspaces are available yet.' : 'Your workspace overview';
    }
}

async function fetchWorkspaces(preferredWorkspaceId = activeWorkspaceId) {
    try {
        const res = await fetch('/api/workspaces', { headers: { Authorization: 'Bearer ' + token } });
        if (res.status === 401) {
            location.replace('/signin.html');
            return;
        }
        if (!res.ok) throw new Error('Failed to load workspaces');
        const data = await res.json();
        const workspaces = Array.isArray(data) ? data : (data.workspaces || []);
        workspaceCount = workspaces.length;
        workspaceList.replaceChildren();

        if (workspaces.length === 0) {
            activeWorkspaceId = null;
            currentWorkspaceObject = null;
            tasksReady = false;
            workspaceList.textContent = '';
            setWorkspaceEmpty(isAdmin ? 'Great projects start here.' : 'No workspaces assigned', isAdmin ? 'Create a workspace to start organizing tasks.' : 'Ask your administrator to add you to a workspace.');
            document.getElementById('workspaceActionButtons').classList.add('hidden');
            updateOverview();
            return;
        }

        document.getElementById('workspaceActionButtons').classList.remove('hidden');
        workspaces.forEach(ws => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'nx-nav-link';
            item.title = ws.description ? `${ws.name} — ${ws.description}` : ws.name;
            item.setAttribute('aria-label', ws.name);
            item.dataset.workspaceId = ws._id;
            item.dataset.sidebarClose = '';
            item.innerHTML = '<span aria-hidden="true" class="material-symbols-rounded">folder</span><span class="nx-nav-label"></span>';
            item.lastElementChild.textContent = ws.name;
            item.addEventListener('click', () => {
                selectWorkspace(ws);
                const heading = document.getElementById('currentWorkspaceTitle');
                heading.focus();
                document.getElementById('workspace').scrollIntoView({ block: 'start' });
            });
            workspaceList.appendChild(item);
        });
        selectWorkspace(workspaces.find(ws => ws._id === preferredWorkspaceId) || workspaces[0]);
    } catch (error) {
        console.error('Failed to load workspaces:', error);
        if (!currentWorkspaceObject) {
            workspaceList.textContent = 'Workspace list unavailable.';
            setWorkspaceEmpty('Workspaces couldn’t load', 'Check your connection and try again.', true);
        } else {
            reportTaskState('Workspace navigation couldn’t refresh. Reload the page to retry.', true);
        }
    } finally {
        hideLoader();
    }
}
document.getElementById('retryWorkspaces').addEventListener('click', () => fetchWorkspaces());
const createWorkspaceToggle = document.getElementById('toggleWorkspaceForm');
createWorkspaceToggle.addEventListener('click', () => {
    const section = document.getElementById('adminCreateWorkspaceCard');
    const opening = section.classList.toggle('hidden') === false;
    createWorkspaceToggle.setAttribute('aria-expanded', String(opening));
    if (opening) {
        if (matchMedia('(max-width: 900px)').matches && document.getElementById('mobileMenuBtn').getAttribute('aria-expanded') === 'true') {
            document.getElementById('mobileMenuBtn').click();
        }
        document.getElementById('wsName').focus();
    }
});

// Select Active Workspace & Configure Role-Specific Views
function selectWorkspace(ws) {
    if (!ws || !ws._id) return;

    const workspaceChanged = activeWorkspaceId !== ws._id;
    activeWorkspaceId = ws._id;
    workspaceList.querySelectorAll('[data-workspace-id]').forEach(item => {
        if (item.dataset.workspaceId === ws._id) item.setAttribute('aria-current', 'true');
        else item.removeAttribute('aria-current');
    });
    if (workspaceChanged) {
        currentTasksCache = [];
        tasksReady = false;
        for (const [sectionId, triggerId] of [['addTaskSection', 'openTaskFormBtn'], ['addMemberSection', 'openMemberModalBtn']]) {
            document.getElementById(sectionId).classList.add('hidden');
            document.getElementById(triggerId).setAttribute('aria-expanded', 'false');
        }
    }
    document.getElementById('workspaceEmpty').classList.add('hidden');
    document.getElementById('boardTools').classList.remove('hidden');
    document.getElementById('workspaceActionButtons').classList.remove('hidden');
    currentWorkspaceObject = ws;

    document.getElementById('currentWorkspaceTitle').textContent = ws.name;
    document.getElementById('currentWorkspaceDesc').textContent = ws.description || 'No description provided';

    const taskBtn = document.getElementById('openTaskFormBtn');
    const formHeader = document.getElementById('taskSectionHeader');
    const submitBtn = document.getElementById('submitTaskBtn');
    const assigneeWrapper = document.getElementById('assigneeWrapper');

    taskBtn.classList.remove('hidden');

    if (isAdmin) {
        taskBtn.textContent = '+ Add Task';
        taskBtn.className = 'btn btn-primary';
        if (formHeader) formHeader.textContent = 'Create New Task';
        if (submitBtn) {
            submitBtn.textContent = 'Save Task';
            submitBtn.className = 'btn btn-primary col-span-1';
        }
        if (assigneeWrapper) assigneeWrapper.classList.remove('hidden');
    } else {
        taskBtn.textContent = '+ Log Today\'s Work';
        taskBtn.className = 'btn btn-emerald';
        if (formHeader) formHeader.textContent = 'Log Daily Work / Progress';
        if (submitBtn) {
            submitBtn.textContent = 'Post Daily Log';
            submitBtn.className = 'btn btn-emerald col-span-1';
        }
        if (assigneeWrapper) assigneeWrapper.classList.add('hidden');
    }

    const isOwner = ws.owner && (ws.owner._id === user.id || ws.owner === user.id);
    if (isAdmin || isOwner) {
        document.getElementById('openMemberModalBtn')?.classList.remove('hidden');
    } else {
        document.getElementById('openMemberModalBtn')?.classList.add('hidden');
    }

    populateAssigneeSelect();
    fetchTasks(ws._id);
}

// Populate Member Dropdowns for Tasks
function populateAssigneeSelect() {
    const assigneeSelect = document.getElementById('taskAssignee');
    if (!assigneeSelect || !currentWorkspaceObject) return;

    assigneeSelect.innerHTML = '<option value="">Unassigned</option>';

    const membersList = [];
    if (currentWorkspaceObject.owner && typeof currentWorkspaceObject.owner === 'object') {
        membersList.push(currentWorkspaceObject.owner);
    }

    if (Array.isArray(currentWorkspaceObject.members)) {
        currentWorkspaceObject.members.forEach(m => {
            if (m && typeof m === 'object' && !membersList.some(existing => existing._id === m._id)) {
                membersList.push(m);
            }
        });
    }

    membersList.forEach((member) => {
        const opt = document.createElement('option');
        opt.value = member._id;
        opt.textContent = member.name ? `${member.name} (${member.email})` : member.email;
        assigneeSelect.appendChild(opt);
    });
}

// Visibility Toggles
document.getElementById('openTaskFormBtn').addEventListener('click', () => {
    const sec = document.getElementById('addTaskSection');
    const isOpening = sec.classList.contains('hidden');
    sec.classList.toggle('hidden');
    document.getElementById('openTaskFormBtn').setAttribute('aria-expanded', String(isOpening));
    if (isOpening) {
        if (typeof clearFormError === 'function') clearFormError('createTaskAlert');
        if (typeof setFieldError === 'function') setFieldError('taskTitle', '');
        document.getElementById('taskTitle').focus();
    }
});

document.getElementById('openMemberModalBtn')?.addEventListener('click', () => {
    const sec = document.getElementById('addMemberSection');
    const isOpening = sec?.classList.contains('hidden');
    sec?.classList.toggle('hidden');
    document.getElementById('openMemberModalBtn').setAttribute('aria-expanded', String(isOpening));
    if (isOpening) {
        if (typeof setFieldError === 'function') setFieldError('inviteEmail', '');
        const msg = document.getElementById('inviteMsg');
        if (msg) msg.classList.add('hidden');
        document.getElementById('inviteEmail').focus();
    }
});

function assigneeId(task) {
    return task.assignedTo?._id || task.assignedTo;
}

function makeAssignee(task) {
    const person = task.assignedTo;
    const name = person?.name || person?.email || 'Unassigned';
    const wrapper = document.createElement('span');
    wrapper.className = 'nx-assignee';
    if (person?.name || person?.email) {
        const avatar = document.createElement('span');
        avatar.className = 'nx-assignee-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = name.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase();
        wrapper.append(avatar);
    }
    const label = document.createElement('span');
    label.textContent = name;
    wrapper.append(label);
    return wrapper;
}

function makePriority(priority) {
    const badge = document.createElement('span');
    badge.className = `badge ${priority === 'High' ? 'badge-red' : priority === 'Medium' ? 'bg-yellow-100 text-yellow-800' : 'badge-gray'}`;
    badge.textContent = priority;
    return badge;
}

function makeTaskTitle(task) {
    const title = document.createElement('button');
    title.type = 'button';
    title.className = 'nx-task-title';
    title.textContent = task.title;
    title.addEventListener('click', event => openDetailsModal(task._id, event));
    return title;
}

function makeActions(task, includeAdminActions) {
    const actions = document.createElement('div');
    actions.className = 'nx-task-actions';
    const add = (icon, name, action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = name;
        button.setAttribute('aria-label', `${name}: ${task.title}`);
        const glyph = document.createElement('span');
        glyph.className = 'material-symbols-rounded text-base';
        glyph.textContent = icon;
        glyph.setAttribute('aria-hidden', 'true');
        button.append(glyph);
        button.addEventListener('click', action);
        button.disabled = pendingMoves.has(task._id);
        actions.append(button);
        return button;
    };
    add('swap_horiz', 'Move task', event => openMoveModal(task._id, event));
    if (isAdmin && includeAdminActions) {
        add('edit', 'Edit task', () => openEditModal(task._id));
        add('delete', 'Delete task', () => deleteTask(task._id)).classList.add('nx-delete');
    }
    return actions;
}

function makeTaskCard(task) {
    const card = document.createElement('article');
    card.className = 'nx-task';
    card.dataset.taskId = task._id;
    card.draggable = !pendingMoves.has(task._id);
    card.classList.toggle('is-pending', !card.draggable);
    const top = document.createElement('div');
    top.className = 'nx-task-top';
    top.append(makeTaskTitle(task), makeActions(task, false));
    const meta = document.createElement('div');
    meta.className = 'nx-task-meta';
    meta.append(makePriority(task.priority), makeAssignee(task));
    card.append(top, meta);
    card.addEventListener('dragstart', event => {
        draggedTaskId = task._id;
        event.dataTransfer.setData('text/plain', task._id);
        event.dataTransfer.effectAllowed = 'move';
        card.classList.add('is-dragging');
    });
    card.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        clearDrag();
    });
    return card;
}

function visibleTasks() {
    return assignedFilter.checked
        ? currentTasksCache.filter(task => assigneeId(task) === (user.id || user._id))
        : currentTasksCache;
}

function renderTasks() {
    const region = document.getElementById('taskView');
    region.classList.toggle('hidden', !tasksReady);
    if (!tasksReady) document.getElementById('noTasks').classList.add('hidden');
    const list = view === 'list';
    document.getElementById('kanbanBoard').classList.toggle('hidden', list);
    document.getElementById('kanbanMobileTabs').classList.toggle('hidden', list);
    document.getElementById('taskListView').classList.toggle('hidden', !list);
    document.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
    updateOverview();
    if (!tasksReady) return;

    const tasks = visibleTasks();
    const empty = document.getElementById('noTasks');
    empty.classList.toggle('hidden', tasks.length > 0);
    document.getElementById('noTasksTitle').textContent = assignedFilter.checked ? 'You’re all caught up!' : 'No tasks in this workspace yet';
    document.getElementById('noTasksMessage').textContent = assignedFilter.checked
        ? 'Turn off My tasks to see the full workspace board.'
        : isAdmin ? 'Add a task to give your team a next step.' : 'Log your work when you’re ready.';
    for (const [status, key] of Object.entries(laneIds)) {
        const lane = document.getElementById(`col-${key}`);
        const cards = tasks.filter(task => task.status === status);
        lane.replaceChildren(...(list ? [] : cards.map(makeTaskCard)));
        if (!cards.length && !list) {
            const empty = document.createElement('p');
            empty.className = 'nx-column-empty';
            empty.textContent = assignedFilter.checked ? 'No assigned tasks here.' : 'No tasks here yet.';
            lane.append(empty);
        }
        document.getElementById(`count-${key}`).textContent = cards.length;
        document.getElementById(`tab-count-${key}`).textContent = cards.length;
    }
    const rows = document.getElementById('taskRows');
    rows.replaceChildren();
    if (list) {
        for (const task of tasks) {
            const row = rows.insertRow();
            row.dataset.taskId = task._id;
            row.insertCell().append(makeTaskTitle(task));
            row.insertCell().append(makeAssignee(task));
            row.insertCell().textContent = task.status;
            row.insertCell().append(makePriority(task.priority));
            row.insertCell().append(makeActions(task, true));
        }
        if (!tasks.length) {
            const cell = rows.insertRow().insertCell();
            cell.colSpan = 5;
            cell.textContent = assignedFilter.checked ? 'No assigned tasks in this workspace.' : 'No tasks in this workspace yet.';
        }
    }
}

async function fetchTasks(workspaceId) {
    if (!workspaceId || workspaceId !== activeWorkspaceId) return;
    const request = ++taskRequest;
    const region = document.getElementById('taskView');
    region.setAttribute('aria-busy', 'true');
    if (!tasksReady) {
        renderTasks();
        reportTaskState('Loading tasks…');
    }
    try {
        const res = await fetch(`/api/tasks/workspace/${workspaceId}`, { headers: { Authorization: 'Bearer ' + token } });
        if (request !== taskRequest || workspaceId !== activeWorkspaceId) return;
        if (res.status === 401) {
            location.replace('/signin.html');
            return;
        }
        if (res.status === 403 || res.status === 404) {
            currentTasksCache = [];
            tasksReady = false;
            renderTasks();
            document.getElementById('workspaceActionButtons').classList.add('hidden');
            document.getElementById('boardTools').classList.add('hidden');
            document.getElementById('addTaskSection').classList.add('hidden');
            document.getElementById('addMemberSection').classList.add('hidden');
            reportTaskState(res.status === 403 ? 'You don’t have access to this board.' : 'This workspace is no longer available.', true);
            return;
        }
        if (!res.ok) throw new Error('Tasks couldn’t load.');
        const data = await res.json();
        if (request !== taskRequest || workspaceId !== activeWorkspaceId) return;
        currentTasksCache = Array.isArray(data) ? data : data.tasks || [];
        tasksReady = true;
        renderTasks();
        reportTaskState();
    } catch (error) {
        if (request !== taskRequest || workspaceId !== activeWorkspaceId) return;
        console.error('Failed to load tasks:', error);
        renderTasks();
        reportTaskState(tasksReady ? 'Tasks couldn’t refresh. Showing the last loaded tasks.' : 'Tasks couldn’t load. Check your access and connection.', true, true);
    } finally {
        if (request === taskRequest) region.setAttribute('aria-busy', 'false');
    }
}

document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    view = button.dataset.view;
    localStorage.setItem('nexus.taskView', view);
    renderTasks();
}));
assignedFilter.addEventListener('change', renderTasks);

function clearDrag() {
    document.querySelectorAll('.nx-drop-target').forEach(column => column.classList.remove('nx-drop-target'));
    draggedTaskId = null;
}

function initKanbanDropzones() {
    document.querySelectorAll('.kanban-col').forEach(column => {
        const status = column.dataset.status;
        column.addEventListener('dragover', event => {
            const task = currentTasksCache.find(item => item._id === draggedTaskId);
            if (!task || task.status === status || pendingMoves.has(task._id)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            column.classList.add('nx-drop-target');
        });
        column.addEventListener('dragleave', event => {
            if (!column.contains(event.relatedTarget)) column.classList.remove('nx-drop-target');
        });
        column.addEventListener('drop', event => {
            if (!draggedTaskId) return;
            event.preventDefault();
            const taskId = draggedTaskId;
            clearDrag();
            executeMove(taskId, status);
        });
    });
}

// ----------------- Edit Modal Logic (Admin Only) -----------------

window.openEditModal = function (taskId) {
    if (!isAdmin) return;
    const task = currentTasksCache.find((t) => t._id === taskId);
    if (!task) return;

    if (typeof clearFormError === 'function') clearFormError('editTaskAlert');
    if (typeof setFieldError === 'function') setFieldError('editTaskTitle', '');

    document.getElementById('editTaskId').value = task._id;
    document.getElementById('editTaskTitle').value = task.title;
    document.getElementById('editTaskDesc').value = task.description || '';
    document.getElementById('editTaskPriority').value = task.priority;

    const editAssigneeSelect = document.getElementById('editTaskAssignee');
    const mainAssigneeSelect = document.getElementById('taskAssignee');
    editAssigneeSelect.innerHTML = mainAssigneeSelect.innerHTML;

    editAssigneeSelect.value = task.assignedTo
        ? (typeof task.assignedTo === 'object' ? task.assignedTo._id : task.assignedTo)
        : '';

    showAppDialog(document.getElementById('editTaskModal'), '#editTaskTitle');
};

const closeEditModal = () => {
    closeAppDialog(document.getElementById('editTaskModal'));
};

document.getElementById('closeEditModalBtn').addEventListener('click', closeEditModal);
document.getElementById('cancelEditModalBtn').addEventListener('click', closeEditModal);

const editModal = document.getElementById('editTaskModal');
if (editModal) {
    editModal.addEventListener('click', (e) => {
        if (e.target === editModal) closeEditModal();
    });
}

// ----------------- Mobile Quick-Move Modal Logic -----------------

window.openMoveModal = function (taskId, ev) {
    if (ev) ev.stopPropagation();

    const task = currentTasksCache.find((t) => t._id === taskId);
    if (!task) return;

    document.getElementById('moveTaskId').value = task._id;
    const subtitle = document.getElementById('moveTaskSubtitle');
    if (subtitle) {
        subtitle.textContent = `"${task.title}"`;
    }

    const optionBtns = document.querySelectorAll('.move-option-btn');
    optionBtns.forEach((btn) => {
        const btnStatus = btn.dataset.status;
        const isCurrent = btnStatus === task.status;
        const badge = btn.querySelector('.status-indicator-badge');

        if (isCurrent) {
            btn.classList.add('is-current');
            btn.disabled = true;
            if (badge) badge.innerHTML = `<span class="material-symbols-rounded text-xs mr-1 text-green-600 font-bold">check</span> Current`;
        } else {
            btn.classList.remove('is-current');
            btn.disabled = false;
            if (badge) badge.innerHTML = `<span class="material-symbols-rounded text-xs">chevron_right</span>`;
        }
    });

    const modal = document.getElementById('moveTaskModal');
    if (modal) showAppDialog(modal, '#closeMoveModalBtn', ev?.currentTarget);
};

const closeMoveModal = () => {
    const modal = document.getElementById('moveTaskModal');
    if (modal) closeAppDialog(modal);
};

async function executeMove(taskId, newStatus) {
    closeMoveModal();
    const task = currentTasksCache.find(item => item._id === taskId);
    if (!task || !Object.hasOwn(laneIds, newStatus) || task.status === newStatus || pendingMoves.has(taskId)) return;
    const workspaceId = activeWorkspaceId;
    const taskSelector = `[data-task-id="${CSS.escape(taskId)}"]`;
    const taskElement = document.querySelector(`#taskView ${taskSelector}`);
    const restoreFocus = taskElement?.contains(document.activeElement);
    pendingMoves.add(taskId);
    if (taskElement) {
        taskElement.draggable = false;
        taskElement.classList.add('is-pending');
        taskElement.querySelectorAll('.nx-task-actions button').forEach(button => { button.disabled = true; });
    }
    reportTaskState('Moving task…');
    try {
        const res = await fetch(`/api/tasks/${taskId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ status: newStatus })
        });
        if (!res.ok) throw new Error('Status update failed');
        if (activeWorkspaceId !== workspaceId) return;
        const updated = await res.json();
        if (activeWorkspaceId !== workspaceId) return;
        const current = currentTasksCache.find(item => item._id === taskId);
        if (current) {
            current.status = updated.status || newStatus;
            current.updatedAt = updated.updatedAt || current.updatedAt;
        }
        if (matchMedia('(max-width: 767px)').matches) {
            document.querySelector(`.kanban-tab-btn[data-tab="${newStatus}"]`)?.click();
        }
        reportTaskState(`Task moved to ${newStatus}.`);
    } catch (error) {
        console.error('Failed to move task:', error);
        if (activeWorkspaceId === workspaceId) reportTaskState('Couldn’t move the task. Its original status was kept.', true);
    } finally {
        pendingMoves.delete(taskId);
        if (activeWorkspaceId === workspaceId) {
            renderTasks();
            if (restoreFocus && document.activeElement === document.body) {
                document.querySelector(`#taskView ${taskSelector} .nx-task-title`)?.focus();
            }
        }
    }
}

function initMoveModalListeners() {
    const closeBtn = document.getElementById('closeMoveModalBtn');
    const cancelBtn = document.getElementById('cancelMoveModalBtn');
    const moveModal = document.getElementById('moveTaskModal');

    if (closeBtn) closeBtn.addEventListener('click', closeMoveModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeMoveModal);

    if (moveModal) {
        moveModal.addEventListener('click', (e) => {
            if (e.target === moveModal) closeMoveModal();
        });
    }

    const optionBtns = document.querySelectorAll('.move-option-btn');
    optionBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const taskId = document.getElementById('moveTaskId').value;
            const newStatus = btn.dataset.status;
            if (taskId && newStatus && !btn.classList.contains('is-current')) {
                executeMove(taskId, newStatus);
            }
        });
    });
}

// ----------------- Task Details (Inspect) Modal Logic -----------------

window.openDetailsModal = function (taskId, ev) {
    if (ev) ev.stopPropagation();

    const task = currentTasksCache.find((t) => t._id === taskId);
    if (!task) return;

    const modal = document.getElementById('taskDetailsModal');
    if (!modal) return;
    modal.dataset.taskId = task._id;
    document.getElementById('detailsDeleteBtn').classList.toggle('hidden', !isAdmin);

    // Issue / Bug badge
    const isBug = task.title.toLowerCase().includes('bug') || task.title.toLowerCase().startsWith('[bug]');
    const issueBadge = document.getElementById('detailsIssueBadge');
    if (issueBadge) {
        if (isBug) {
            issueBadge.classList.remove('hidden');
        } else {
            issueBadge.classList.add('hidden');
        }
    }

    // Title
    const titleEl = document.getElementById('detailsTaskTitle');
    if (titleEl) titleEl.textContent = task.title;

    // Status Badge
    const statusEl = document.getElementById('detailsTaskStatus');
    if (statusEl) {
        statusEl.textContent = task.status;
        if (task.status === 'Completed') {
            statusEl.className = 'badge badge-emerald';
        } else if (task.status === 'In Progress') {
            statusEl.className = 'badge badge-indigo';
        } else {
            statusEl.className = 'badge badge-gray';
        }
    }

    // Priority Badge
    const priorityEl = document.getElementById('detailsTaskPriority');
    if (priorityEl) {
        priorityEl.textContent = task.priority + ' Priority';
        if (task.priority === 'High') {
            priorityEl.className = 'badge bg-red-100 text-red-700 font-semibold';
        } else if (task.priority === 'Medium') {
            priorityEl.className = 'badge bg-yellow-100 text-yellow-800 font-semibold';
        } else {
            priorityEl.className = 'badge bg-gray-100 text-gray-700 font-semibold';
        }
    }

    // Description
    const descEl = document.getElementById('detailsTaskDesc');
    if (descEl) {
        if (task.description && task.description.trim()) {
            descEl.textContent = task.description;
            descEl.classList.remove('italic', 'text-gray-400');
            descEl.classList.add('text-gray-700');
        } else {
            descEl.textContent = 'No description provided for this task.';
            descEl.classList.add('italic', 'text-gray-400');
            descEl.classList.remove('text-gray-700');
        }
    }

    // Assignee
    const assigneeEl = document.getElementById('detailsTaskAssignee');
    const assigneeEmailEl = document.getElementById('detailsTaskAssigneeEmail');
    if (task.assignedTo && typeof task.assignedTo === 'object') {
        if (assigneeEl) assigneeEl.textContent = task.assignedTo.name || 'Unnamed Member';
        if (assigneeEmailEl) assigneeEmailEl.textContent = task.assignedTo.email || '';
    } else {
        if (assigneeEl) assigneeEl.textContent = 'Unassigned';
        if (assigneeEmailEl) assigneeEmailEl.textContent = 'No member assigned yet';
    }

    // Reporter / Created By
    const createdByEl = document.getElementById('detailsTaskCreatedBy');
    const createdByEmailEl = document.getElementById('detailsTaskCreatedByEmail');
    if (task.createdBy && typeof task.createdBy === 'object') {
        if (createdByEl) createdByEl.textContent = task.createdBy.name || 'Project Member';
        if (createdByEmailEl) createdByEmailEl.textContent = task.createdBy.email || '';
    } else {
        if (createdByEl) createdByEl.textContent = 'System / Workspace';
        if (createdByEmailEl) createdByEmailEl.textContent = '';
    }

    // Created & Updated timestamps using .toLocaleString()
    const createdAtEl = document.getElementById('detailsTaskCreatedAt');
    if (createdAtEl) {
        createdAtEl.textContent = task.createdAt
            ? new Date(task.createdAt).toLocaleString()
            : 'N/A';
    }

    const updatedAtEl = document.getElementById('detailsTaskUpdatedAt');
    if (updatedAtEl) {
        updatedAtEl.textContent = task.updatedAt
            ? new Date(task.updatedAt).toLocaleString()
            : 'N/A';
    }

    // MongoDB Task ID
    const taskIdEl = document.getElementById('detailsTaskId');
    if (taskIdEl) taskIdEl.textContent = task._id;

    // Admin Edit Button Shortcut
    const editBtn = document.getElementById('detailsEditBtn');
    if (editBtn) {
        if (isAdmin) {
            editBtn.classList.remove('hidden');
        } else {
            editBtn.classList.add('hidden');
        }
    }

    showAppDialog(modal, '#closeDetailsModalBtn', ev?.currentTarget);
};

const closeDetailsModal = () => {
    const modal = document.getElementById('taskDetailsModal');
    if (modal) closeAppDialog(modal);
};

function initDetailsModalListeners() {
    const closeBtn = document.getElementById('closeDetailsModalBtn');
    const cancelBtn = document.getElementById('cancelDetailsModalBtn');
    const editBtn = document.getElementById('detailsEditBtn');
    const modal = document.getElementById('taskDetailsModal');

    if (closeBtn) closeBtn.addEventListener('click', closeDetailsModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeDetailsModal);

    document.getElementById('detailsDeleteBtn').addEventListener('click', () => {
        closeDetailsModal();
        deleteTask(modal.dataset.taskId);
    });

    if (editBtn) {
        editBtn.addEventListener('click', () => {
            const taskId = modal.dataset.taskId;
            closeDetailsModal();
            if (taskId && window.openEditModal) {
                window.openEditModal(taskId);
            }
        });
    }

    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeDetailsModal();
        });
    }
}

document.getElementById('editTaskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFormError('editTaskAlert');

    if (!validateGroup(e.target)) return;

    const taskId = document.getElementById('editTaskId').value;
    const title = document.getElementById('editTaskTitle').value.trim();
    const description = document.getElementById('editTaskDesc').value.trim();
    const priority = document.getElementById('editTaskPriority').value;
    const assignedTo = document.getElementById('editTaskAssignee').value;

    try {
        const res = await fetch(`/api/tasks/${taskId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({
                title,
                description,
                priority,
                assignedTo: assignedTo && assignedTo.trim() !== '' ? assignedTo : null
            })
        });

        if (res.ok) {
            closeEditModal();
            showSuccessToast('Task updated successfully!');
            fetchTasks(activeWorkspaceId);
        } else {
            const data = await res.json();
            showFormError(data.message || 'Failed to update task', 'editTaskAlert');
        }
    } catch (err) {
        console.error('Edit task error:', err);
        showFormError('Could not connect to the server. Check your connection and try again.', 'editTaskAlert');
    }
});

// Delete Task (Admin Only)
window.deleteTask = async function (taskId) {
    if (!isAdmin || !confirm('Are you sure you want to delete this task?')) return;

    try {
        const res = await fetch('/api/tasks/' + taskId, {
            method: 'DELETE',
            headers: { 'Authorization': 'Bearer ' + token }
        });

        if (res.ok) {
            showSuccessToast('Task deleted successfully!');
            fetchTasks(activeWorkspaceId);
        } else {
            const data = await res.json();
            alert(data.message || 'Failed to delete task');
        }
    } catch (err) {
        console.error('Delete task failed:', err);
        reportTaskState('The task couldn’t be deleted. Try again.', true);
    }
};


// Workspace Creation (Admin Only)
const createWsForm = document.getElementById('createWorkspaceForm');
if (createWsForm) {
    createWsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearFormError('createWsAlert');

        if (!validateGroup(createWsForm)) return;

        const name = document.getElementById('wsName').value.trim();
        const description = document.getElementById('wsDesc').value.trim();

        try {
            const res = await fetch('/api/workspaces', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({ name, description })
            });

            const data = await res.json();

            if (res.ok) {
                document.getElementById('wsName').value = '';
                document.getElementById('wsDesc').value = '';

                showSuccessToast('Workspace created successfully!');
                document.getElementById('adminCreateWorkspaceCard').classList.add('hidden');
                createWorkspaceToggle.setAttribute('aria-expanded', 'false');
                await fetchWorkspaces((data.workspace || data)._id);
                document.getElementById('currentWorkspaceTitle').focus();
            } else {
                showFormError(data.message || 'Failed to create workspace', 'createWsAlert');
            }
        } catch (err) {
            console.error('Create workspace error:', err);
            showFormError('Could not connect to the server. Check your connection and try again.', 'createWsAlert');
        }
    });
}

// Task / Daily Log Creation
document.getElementById('createTaskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFormError('createTaskAlert');

    if (!activeWorkspaceId) return;
    if (!validateGroup(e.target)) return;

    let title = document.getElementById('taskTitle').value.trim();
    const description = document.getElementById('taskDesc').value.trim();
    const priority = document.getElementById('taskPriority').value;
    const status = document.getElementById('taskStatus').value;

    let assignedTo = null;
    if (!isAdmin) {
        const todayStr = new Date().toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
        title = `[Daily: ${todayStr}] ${title}`;
        assignedTo = user.id || user._id;
    } else {
        const selected = document.getElementById('taskAssignee').value;
        assignedTo = selected && selected.trim() !== '' ? selected : null;
    }

    const payload = {
        title,
        description,
        priority,
        workspace: activeWorkspaceId,
        assignedTo,
        status,
        dueDate: document.getElementById('taskDueDate')?.value || null,
        estimatedHours: document.getElementById('taskEstimatedHours')?.value || null,
        requiredSkills: document.getElementById('taskRequiredSkills')?.value || ''
    };

    try {
        const res = await fetch('/api/tasks', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            document.getElementById('taskTitle').value = '';
            document.getElementById('taskDesc').value = '';
            const reqSkillsEl = document.getElementById('taskRequiredSkills');
            if (reqSkillsEl) reqSkillsEl.value = '';
            const dueEl = document.getElementById('taskDueDate');
            if (dueEl) dueEl.value = '';
            const estEl = document.getElementById('taskEstimatedHours');
            if (estEl) estEl.value = '';
            document.getElementById('addTaskSection').classList.add('hidden');
            document.getElementById('openTaskFormBtn').setAttribute('aria-expanded', 'false');
            document.getElementById('openTaskFormBtn').focus();
            showSuccessToast('Task created successfully!');
            fetchTasks(activeWorkspaceId);
        } else {
            const errData = await res.json();
            showFormError(errData.message || 'Failed to record work entry', 'createTaskAlert');
        }
    } catch (err) {
        console.error('Task creation error:', err);
        showFormError('Could not connect to the server. Check your connection and try again.', 'createTaskAlert');
    }
});

// Invite Member to Workspace
document.getElementById('inviteMemberForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeWorkspaceId) return;

    if (!validateGroup(e.target)) return;

    const emailInput = document.getElementById('inviteEmail');
    const msg = document.getElementById('inviteMsg');
    const email = emailInput.value.trim();

    try {
        const res = await fetch('/api/workspaces/' + activeWorkspaceId + '/members', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            },
            body: JSON.stringify({ email })
        });

        const data = await res.json();
        msg.classList.remove('hidden');

        if (res.ok) {
            msg.className = 'text-xs mt-2 text-green-600 font-medium';
            msg.textContent = 'Member added to workspace!';
            emailInput.value = '';
            showSuccessToast('Member added to workspace!');

            await fetchWorkspaces();

            setTimeout(() => {
                msg.classList.add('hidden');
                document.getElementById('addMemberSection')?.classList.add('hidden');
                document.getElementById('openMemberModalBtn').setAttribute('aria-expanded', 'false');
            }, 2500);
        } else {
            msg.className = 'text-xs mt-2 text-red-600 font-medium';
            msg.textContent = data.message || 'Failed to add member';
        }
    } catch (err) {
        console.error('Invite member error:', err);
        msg.className = 'text-xs mt-2 text-red-600 font-medium';
        msg.textContent = 'Could not connect to the server. Check your connection and try again.';
        msg.classList.remove('hidden');
    }
});

// ----------------- Mobile Responsive Helpers -----------------

function initMobileKanbanTabs() {
    const tabs = document.querySelectorAll('.kanban-tab-btn');
    const cols = document.querySelectorAll('.kanban-col');

    tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
            const targetStatus = tab.dataset.tab;
            tabs.forEach(item => {
                item.classList.toggle('active', item === tab);
                item.setAttribute('aria-pressed', String(item === tab));
            });

            cols.forEach((col) => {
                if (col.dataset.status === targetStatus) {
                    col.classList.add('mobile-active');
                } else {
                    col.classList.remove('mobile-active');
                }
            });
        });
    });
}

// Live validation for forms
['#createWorkspaceForm', '#inviteMemberForm', '#createTaskForm', '#editTaskForm'].forEach((f) => {
    if (typeof bindLiveValidation === 'function') bindLiveValidation(f);
});

// Advisory Smart Task Assignment Recommendations (Admin Only)
async function loadSmartTaskRecommendations() {
    const wrapper = document.getElementById('smartRecommendWrapper');
    const list = document.getElementById('smartRecommendList');
    if (!wrapper || !list || !isAdmin || !activeWorkspaceId) return;

    wrapper.classList.remove('hidden');
    list.innerHTML = '<div class="text-slate-500 col-span-full py-1">Evaluating workspace members…</div>';

    const skills = document.getElementById('taskRequiredSkills')?.value.trim() || '';
    try {
        const res = await fetch(`/api/tasks/recommend?workspaceId=${encodeURIComponent(activeWorkspaceId)}&skills=${encodeURIComponent(skills)}`, {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        if (!res.ok) throw new Error('Unable to load suggestions');
        const data = await res.json();
        const recs = (data.recommendations || []).slice(0, 3);
        list.replaceChildren();

        if (!recs.length) {
            list.innerHTML = '<div class="text-slate-500 col-span-full py-1">No eligible workspace members found.</div>';
            return;
        }

        for (const rec of recs) {
            const card = document.createElement('div');
            card.className = 'rounded-lg border border-indigo-100 bg-white p-2.5 flex flex-col justify-between gap-2';

            const top = document.createElement('div');
            top.className = 'flex items-start justify-between gap-2';

            const info = document.createElement('div');
            info.className = 'min-w-0';
            const nameEl = document.createElement('div');
            nameEl.className = 'font-semibold text-ink truncate';
            nameEl.textContent = rec.name;
            const metaEl = document.createElement('div');
            metaEl.className = 'text-[11px] text-slate-500 truncate';
            metaEl.textContent = `${rec.availability} · ${rec.activeTaskCount} active`;
            info.append(nameEl, metaEl);

            const scoreBadge = document.createElement('span');
            scoreBadge.className = 'shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700';
            scoreBadge.textContent = `${rec.score}%`;
            top.append(info, scoreBadge);

            const reasonEl = document.createElement('div');
            reasonEl.className = 'text-[11px] text-slate-600 line-clamp-2';
            reasonEl.textContent = (rec.reasons || []).slice(0, 2).join(' · ') || 'Eligible workspace member';

            const selectBtn = document.createElement('button');
            selectBtn.type = 'button';
            selectBtn.className = 'w-full rounded-md border border-indigo-200 bg-indigo-50/70 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 transition';
            selectBtn.textContent = 'Select';
            selectBtn.addEventListener('click', () => {
                const assigneeSel = document.getElementById('taskAssignee');
                if (assigneeSel) assigneeSel.value = rec._id;
            });

            card.append(top, reasonEl, selectBtn);
            list.append(card);
        }
    } catch {
        list.innerHTML = '<div class="text-slate-500 col-span-full py-1">Suggestions unavailable right now.</div>';
    }
}

if (isAdmin) {
    document.getElementById('openTaskFormBtn')?.addEventListener('click', () => {
        setTimeout(loadSmartTaskRecommendations, 60);
    });
    document.getElementById('refreshRecommendBtn')?.addEventListener('click', loadSmartTaskRecommendations);
    let skillRecTimer = null;
    document.getElementById('taskRequiredSkills')?.addEventListener('input', () => {
        clearTimeout(skillRecTimer);
        skillRecTimer = setTimeout(loadSmartTaskRecommendations, 300);
    });
}

// Boot Application
initKanbanDropzones();
initMobileKanbanTabs();
initMoveModalListeners();
initDetailsModalListeners();
fetchWorkspaces();