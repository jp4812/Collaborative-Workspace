// Nexus Team Management Hub Engine
const token = localStorage.getItem('token');
const currentUser = JSON.parse(localStorage.getItem('user') || '{}');

if (!token) {
    window.location.href = '/signin.html';
}

const currentUserId = (currentUser.id || currentUser._id || '').toString();
const isAdmin = currentUser.role === 'Admin';

// Header & Sidebar User Setup
document.getElementById('userName').textContent = currentUser.name || currentUser.email || 'User';
const roleBadge = document.getElementById('userRoleBadge');
roleBadge.textContent = currentUser.role || 'Member';
roleBadge.className = isAdmin ? 'badge badge-purple' : 'badge badge-emerald';

if (isAdmin) {
    document.getElementById('adminActionWrapper')?.classList.remove('hidden');
    document.getElementById('tabBtnWorkload')?.classList.remove('hidden');
    document.getElementById('tabBtnInvitations')?.classList.remove('hidden');
    document.getElementById('deptAdminBtns')?.classList.remove('hidden');
    document.getElementById('openNewAnnouncementBtn')?.classList.remove('hidden');
}

document.getElementById('logoutBtn')?.addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/signin.html';
});

// Shared State
let activeTab = 'members';
let membersPage = 1;
let membersTotalPages = 1;
let departmentsCache = [];
let designationsCache = [];
let workspacesCache = [];
let orgUsersCache = [];
let skillsCache = [];
let openActionMenu = null;

// Utility Helpers
async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token,
            ...(options.headers || {})
        }
    });
    if (res.status === 401) {
        localStorage.removeItem('token');
        window.location.replace('/signin.html');
        throw new Error('Unauthorized');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data.message || 'Request failed.');
    }
    return data;
}

function getInitials(name) {
    return (name || 'U')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => p.charAt(0))
        .join('')
        .toUpperCase();
}

function formatDate(d) {
    if (!d) return '—';
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(d));
}

function availClass(status) {
    if (status === 'Busy') return 'nx-avail-Busy';
    if (status === 'Focus Mode') return 'nx-avail-Focus';
    if (status === 'On Leave') return 'nx-avail-Leave';
    return 'nx-avail-Available';
}

function createAvatarEl(person, sizeClass = 'h-8 w-8 text-xs') {
    const wrap = document.createElement('span');
    wrap.className = `${sizeClass} rounded-full bg-indigo-50 text-indigo-700 font-bold inline-flex items-center justify-center shrink-0 overflow-hidden`;
    if (person?.avatarUrl) {
        const img = document.createElement('img');
        img.src = person.avatarUrl;
        img.alt = '';
        img.className = 'h-full w-full object-cover';
        wrap.appendChild(img);
    } else {
        wrap.textContent = getInitials(person?.name || person?.email);
    }
    return wrap;
}

function renderEmptyState(container, title, subtitle, symbol = 'organize') {
    container.replaceChildren();
    const box = document.createElement('div');
    box.className = 'nx-empty py-10 text-center col-span-full';
    box.innerHTML = `<svg viewBox="25 25 200 160" aria-hidden="true" class="mx-auto mb-3 h-28 w-36"><use href="/images/landing-characters.svg#${symbol}" width="240" height="200"/></svg>`;
    const h = document.createElement('h3');
    h.className = 'text-sm font-semibold text-ink';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'text-xs text-slate-500 mt-1';
    p.textContent = subtitle;
    box.append(h, p);
    container.appendChild(box);
}

function notify(msg) {
    if (typeof showSuccessToast === 'function') {
        showSuccessToast(msg);
    }
}

// Close dropdowns & filter popover on outside click
document.addEventListener('click', (e) => {
    if (openActionMenu && !openActionMenu.contains(e.target)) {
        openActionMenu.querySelector('.nx-action-dropdown')?.classList.add('hidden');
        openActionMenu = null;
    }
    const popoverWrap = document.getElementById('memberFilterPopoverWrap');
    const popover = document.getElementById('memberFilterPopover');
    const toggleBtn = document.getElementById('toggleFilterPopoverBtn');
    if (popover && !popover.classList.contains('hidden') && popoverWrap && !popoverWrap.contains(e.target)) {
        popover.classList.add('hidden');
        toggleBtn?.setAttribute('aria-expanded', 'false');
    }
});

// ============================================================================
// BOOTSTRAP
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
    setupTabs();
    setupMembersControls();
    setupDepartmentControls();
    setupWorkloadControls();
    setupInvitationControls();
    setupActivityControls();
    setupAnnouncementControls();
    setupSelfControls();
    setupDrawerControls();

    try {
        await Promise.all([
            loadOverview(),
            loadReferenceData()
        ]);
        await loadMembers();

        const params = new URLSearchParams(window.location.search);
        if (params.get('profile') === 'me' && currentUserId) {
            openProfileDrawer(currentUserId, false);
            params.delete('profile');
            const nextUrl = window.location.pathname + (params.toString() ? `?${params.toString()}` : '');
            window.history.replaceState({}, '', nextUrl);
        }
    } catch (err) {
        console.error('Team Hub init error:', err);
    } finally {
        if (typeof hideLoader === 'function') hideLoader();
    }
});

async function loadOverview() {
    try {
        const data = await apiFetch('/api/team/overview');
        document.getElementById('kpiTotalMembers').textContent = data.totalMembers ?? 0;
        document.getElementById('kpiActiveEmployees').textContent = data.activeEmployees ?? 0;
        document.getElementById('kpiTotalDepartments').textContent = data.totalDepartments ?? 0;
        document.getElementById('kpiPendingInvites').textContent = data.pendingInvitations ?? 0;
        document.getElementById('kpiAvailableEmployees').textContent = data.availableEmployees ?? 0;
    } catch (err) {
        console.error('Overview load error:', err);
    }
}

async function loadReferenceData() {
    const [deptRes, desigRes, wsRes, usersRes, skillsRes] = await Promise.allSettled([
        apiFetch('/api/departments'),
        apiFetch('/api/departments/designations'),
        apiFetch('/api/workspaces'),
        apiFetch('/api/auth/users'),
        apiFetch('/api/team/skills')
    ]);

    if (deptRes.status === 'fulfilled') departmentsCache = deptRes.value.departments || [];
    if (desigRes.status === 'fulfilled') designationsCache = desigRes.value.designations || [];
    if (wsRes.status === 'fulfilled') workspacesCache = wsRes.value.workspaces || [];
    if (usersRes.status === 'fulfilled') {
        orgUsersCache = (usersRes.value.users || []).filter((u) => u.status !== 'Deactivated');
        const me = orgUsersCache.find((u) => u._id === currentUserId);
        if (me?.availability?.status) {
            const sel = document.getElementById('myAvailabilitySelect');
            if (sel) sel.value = me.availability.status;
            const dot = document.getElementById('myAvailDot');
            if (dot) dot.className = `nx-avail-dot ${availClass(me.availability.status)}`;
        }
    }
    if (skillsRes.status === 'fulfilled') skillsCache = skillsRes.value.skills || [];

    populateSelectOptions();
}

function populateSelectOptions() {
    // Department selects
    const deptSelects = [
        { id: 'filterDeptSelect', defaultLabel: 'All Departments', defaultVal: 'ALL' },
        { id: 'wlDeptFilter', defaultLabel: 'All Departments', defaultVal: 'ALL' },
        { id: 'invEmpDept', defaultLabel: 'None', defaultVal: '' },
        { id: 'annTargetDept', defaultLabel: 'Select Department', defaultVal: '' }
    ];
    for (const cfg of deptSelects) {
        const el = document.getElementById(cfg.id);
        if (!el) continue;
        const prev = el.value;
        el.replaceChildren();
        const def = document.createElement('option');
        def.value = cfg.defaultVal;
        def.textContent = cfg.defaultLabel;
        el.appendChild(def);
        for (const d of departmentsCache) {
            const opt = document.createElement('option');
            opt.value = d._id;
            opt.textContent = d.name;
            el.appendChild(opt);
        }
        if (prev) el.value = prev;
    }

    // Designation select
    const desigSel = document.getElementById('invEmpDesig');
    if (desigSel) {
        desigSel.replaceChildren();
        const none = document.createElement('option');
        none.value = '';
        none.textContent = 'None';
        desigSel.appendChild(none);
        for (const d of designationsCache) {
            const opt = document.createElement('option');
            opt.value = d._id;
            opt.textContent = d.title;
            desigSel.appendChild(opt);
        }
    }

    // Workspaces selects
    for (const id of ['wlWorkspaceFilter', 'annTargetWs']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.replaceChildren();
        const def = document.createElement('option');
        def.value = id === 'wlWorkspaceFilter' ? 'ALL' : '';
        def.textContent = id === 'wlWorkspaceFilter' ? 'All Workspaces' : 'Select Workspace';
        el.appendChild(def);
        for (const ws of workspacesCache) {
            const opt = document.createElement('option');
            opt.value = ws._id;
            opt.textContent = ws.name;
            el.appendChild(opt);
        }
    }

    // Employee selects
    for (const id of ['actEmployeeFilter', 'deptManagerInput']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.replaceChildren();
        const def = document.createElement('option');
        def.value = id === 'actEmployeeFilter' ? 'ALL' : '';
        def.textContent = id === 'actEmployeeFilter' ? 'All Employees' : 'Unassigned';
        el.appendChild(def);
        for (const u of orgUsersCache) {
            const opt = document.createElement('option');
            opt.value = u._id;
            opt.textContent = u.name;
            el.appendChild(opt);
        }
    }
}

// ============================================================================
// TABS NAVIGATION
// ============================================================================

function setupTabs() {
    document.querySelectorAll('.nx-hub-tab').forEach((btn) => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
}

function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.nx-hub-tab').forEach((b) => {
        b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    });
    document.querySelectorAll('.nx-tab-panel').forEach((p) => {
        p.classList.toggle('hidden', p.id !== `panel-${tab}`);
    });

    if (tab === 'members') loadMembers();
    else if (tab === 'departments') loadDepartments();
    else if (tab === 'workload' && isAdmin) loadWorkload();
    else if (tab === 'invitations' && isAdmin) loadInvitations();
    else if (tab === 'activity') loadActivity();
    else if (tab === 'announcements') loadAnnouncements();
}

// ============================================================================
// SELF AVAILABILITY & PROFILE QUICK ACTIONS
// ============================================================================

function setupSelfControls() {
    const sel = document.getElementById('myAvailabilitySelect');
    sel?.addEventListener('change', async () => {
        const status = sel.value;
        document.getElementById('myAvailDot').className = `nx-avail-dot ${availClass(status)}`;
        try {
            await apiFetch('/api/team/members/me', {
                method: 'PATCH',
                body: JSON.stringify({ availability: { status } })
            });
            notify(`Availability updated to ${status}`);
            loadOverview();
            if (activeTab === 'members') loadMembers();
        } catch (err) {
            alert(err.message);
        }
    });
}

// ============================================================================
// TAB 1: MEMBERS DIRECTORY
// ============================================================================

function setupMembersControls() {
    let searchTimer = null;
    document.getElementById('memberSearchInput')?.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            membersPage = 1;
            loadMembers();
        }, 250);
    });

    const popover = document.getElementById('memberFilterPopover');
    const toggleBtn = document.getElementById('toggleFilterPopoverBtn');
    toggleBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = popover.classList.toggle('hidden');
        toggleBtn.setAttribute('aria-expanded', String(!isHidden));
    });

    for (const id of ['filterDeptSelect', 'filterRoleSelect', 'filterAvailSelect', 'sortMembersSelect']) {
        document.getElementById(id)?.addEventListener('change', () => {
            membersPage = 1;
            loadMembers();
        });
    }

    document.getElementById('clearMemberFiltersBtn')?.addEventListener('click', () => {
        document.getElementById('memberSearchInput').value = '';
        document.getElementById('filterDeptSelect').value = 'ALL';
        document.getElementById('filterRoleSelect').value = 'ALL';
        document.getElementById('filterAvailSelect').value = 'ALL';
        membersPage = 1;
        loadMembers();
    });

    document.getElementById('membersPrevBtn')?.addEventListener('click', () => {
        if (membersPage > 1) {
            membersPage--;
            loadMembers();
        }
    });
    document.getElementById('membersNextBtn')?.addEventListener('click', () => {
        if (membersPage < membersTotalPages) {
            membersPage++;
            loadMembers();
        }
    });
}

function updateFilterChipsUI() {
    const search = document.getElementById('memberSearchInput')?.value.trim() || '';
    const deptEl = document.getElementById('filterDeptSelect');
    const roleEl = document.getElementById('filterRoleSelect');
    const availEl = document.getElementById('filterAvailSelect');

    const chips = [];
    if (search) chips.push({ key: 'search', label: `Search: "${search}"`, clear: () => { document.getElementById('memberSearchInput').value = ''; } });
    if (deptEl && deptEl.value !== 'ALL') {
        const label = deptEl.options[deptEl.selectedIndex]?.textContent || 'Department';
        chips.push({ key: 'dept', label: `Department: ${label}`, clear: () => { deptEl.value = 'ALL'; } });
    }
    if (roleEl && roleEl.value !== 'ALL') {
        chips.push({ key: 'role', label: `Role: ${roleEl.value}`, clear: () => { roleEl.value = 'ALL'; } });
    }
    if (availEl && availEl.value !== 'ALL') {
        chips.push({ key: 'avail', label: `Availability: ${availEl.value}`, clear: () => { availEl.value = 'ALL'; } });
    }

    const popoverFilterCount = chips.filter((c) => c.key !== 'search').length;
    const countBadge = document.getElementById('activeFilterCount');
    if (countBadge) {
        countBadge.textContent = String(popoverFilterCount);
        countBadge.classList.toggle('hidden', popoverFilterCount === 0);
    }

    const clearBtn = document.getElementById('clearMemberFiltersBtn');
    if (clearBtn) {
        clearBtn.classList.toggle('hidden', chips.length === 0);
    }

    const chipsWrap = document.getElementById('activeFilterChips');
    if (!chipsWrap) return;
    chipsWrap.replaceChildren();
    chipsWrap.classList.toggle('hidden', chips.length === 0);

    for (const c of chips) {
        const chip = document.createElement('span');
        chip.className = 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-700';
        const txt = document.createElement('span');
        txt.textContent = c.label;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'text-slate-400 hover:text-ink';
        rm.setAttribute('aria-label', `Remove ${c.label}`);
        rm.innerHTML = '<span class="material-symbols-rounded">close</span>';
        rm.addEventListener('click', () => {
            c.clear();
            membersPage = 1;
            loadMembers();
        });
        chip.append(txt, rm);
        chipsWrap.appendChild(chip);
    }
}

async function loadMembers() {
    updateFilterChipsUI();
    const container = document.getElementById('membersTableContainer');
    const search = document.getElementById('memberSearchInput')?.value.trim() || '';
    const department = document.getElementById('filterDeptSelect')?.value || 'ALL';
    const role = document.getElementById('filterRoleSelect')?.value || 'ALL';
    const availability = document.getElementById('filterAvailSelect')?.value || 'ALL';
    const [sortBy, sortOrder] = (document.getElementById('sortMembersSelect')?.value || 'name:asc').split(':');

    const params = new URLSearchParams({
        search,
        department,
        role,
        availability,
        sortBy,
        sortOrder,
        page: String(membersPage),
        limit: '15'
    });

    try {
        const data = await apiFetch(`/api/team/members?${params.toString()}`);
        const members = data.members || [];
        membersTotalPages = data.totalPages || 1;

        const matchEl = document.getElementById('membersMatchCount');
        if (matchEl) {
            matchEl.textContent = `${data.total ?? members.length} ${(data.total ?? members.length) === 1 ? 'member' : 'members'}`;
        }

        renderMembersTable(container, members);

        const pag = document.getElementById('membersPagination');
        if (data.total > 15) {
            pag.classList.remove('hidden');
            document.getElementById('membersPageInfo').textContent = `Page ${data.page} of ${data.totalPages} (${data.total} members)`;
            document.getElementById('membersPrevBtn').disabled = data.page <= 1;
            document.getElementById('membersNextBtn').disabled = data.page >= data.totalPages;
        } else {
            pag.classList.add('hidden');
        }
    } catch (err) {
        container.innerHTML = `<div class="p-6 text-center text-xs text-red-600">${err.message}</div>`;
    }
}

function renderMembersTable(container, members) {
    container.replaceChildren();
    if (!members.length) {
        renderEmptyState(container, 'No team members found', 'Try adjusting your search or filter criteria.', 'organize');
        return;
    }

    const table = document.createElement('table');
    table.className = 'nx-members-table w-full text-left border-collapse text-xs';
    table.innerHTML = `
        <thead class="bg-slate-50/75 text-[11px] font-medium uppercase tracking-wider text-slate-500 border-b border-slate-200/80">
            <tr>
                <th class="px-4 py-2.5">Member</th>
                <th class="px-3 py-2.5">Department & Designation</th>
                <th class="px-3 py-2.5">Role</th>
                <th class="px-3 py-2.5">Availability</th>
                <th class="px-3 py-2.5 text-center">Active Tasks</th>
                <th class="px-3 py-2.5">Joined</th>
                <th class="px-4 py-2.5 text-right">Actions</th>
            </tr>
        </thead>
    `;
    const tbody = document.createElement('tbody');
    tbody.className = 'divide-y divide-slate-100';

    for (const m of members) {
        const tr = document.createElement('tr');

        // 1. Member (Avatar + Name + Email underneath)
        const tdMember = document.createElement('td');
        tdMember.className = 'px-4 py-2';
        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'flex items-center gap-3 text-left group';
        nameBtn.addEventListener('click', () => openProfileDrawer(m._id, false));
        nameBtn.appendChild(createAvatarEl(m, 'h-8 w-8 text-xs'));
        const textStack = document.createElement('div');
        textStack.className = 'min-w-0';
        const nameSpan = document.createElement('div');
        nameSpan.className = 'font-medium text-ink group-hover:text-primary truncate';
        nameSpan.textContent = m.name || 'Unnamed';
        const emailSpan = document.createElement('div');
        emailSpan.className = 'text-[11px] text-slate-400 truncate';
        emailSpan.textContent = m.email || '—';
        textStack.append(nameSpan, emailSpan);
        nameBtn.appendChild(textStack);
        tdMember.appendChild(nameBtn);

        // 2. Department & Designation combined
        const tdDeptDesig = document.createElement('td');
        tdDeptDesig.className = 'px-3 py-2';
        const deptName = m.department?.name || '';
        const desigTitle = m.designation?.title || '';
        if (!deptName && !desigTitle) {
            tdDeptDesig.innerHTML = '<span class="text-slate-400">—</span>';
        } else {
            const deptEl = document.createElement('div');
            deptEl.className = deptName ? 'text-slate-700' : 'text-slate-400';
            deptEl.textContent = deptName || '—';
            const desigEl = document.createElement('div');
            desigEl.className = 'text-[11px] text-slate-400';
            desigEl.textContent = desigTitle || '—';
            tdDeptDesig.append(deptEl, desigEl);
        }

        // 3. Role
        const tdRole = document.createElement('td');
        tdRole.className = 'px-3 py-2';
        const rBadge = document.createElement('span');
        rBadge.className = `badge ${m.role === 'Admin' ? 'badge-purple' : 'badge-emerald'}`;
        rBadge.textContent = m.role;
        tdRole.appendChild(rBadge);

        // 4. Availability
        const tdAvail = document.createElement('td');
        tdAvail.className = 'px-3 py-2';
        const availStatus = m.availability?.status || 'Available';
        const availWrap = document.createElement('span');
        availWrap.className = 'inline-flex items-center gap-1.5 text-slate-600';
        const dot = document.createElement('span');
        dot.className = `nx-avail-dot ${availClass(availStatus)}`;
        const txt = document.createElement('span');
        txt.textContent = availStatus;
        availWrap.append(dot, txt);
        tdAvail.appendChild(availWrap);

        // 5. Active task count
        const tdTasks = document.createElement('td');
        tdTasks.className = 'px-3 py-2 text-center text-slate-700 tabular-nums';
        tdTasks.textContent = String(m.activeTaskCount ?? 0);

        // 6. Joining date
        const tdJoin = document.createElement('td');
        tdJoin.className = 'px-3 py-2 text-slate-500 whitespace-nowrap';
        tdJoin.textContent = formatDate(m.joiningDate);

        // 7. Actions dropdown
        const tdAct = document.createElement('td');
        tdAct.className = 'px-4 py-2 text-right';
        const menuWrap = document.createElement('div');
        menuWrap.className = 'nx-action-menu';

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-ink';
        trigger.setAttribute('aria-label', `Actions for ${m.name}`);
        trigger.innerHTML = '<span class="material-symbols-rounded">more_horiz</span>';

        const dropdown = document.createElement('div');
        dropdown.className = 'nx-action-dropdown hidden';

        const addItem = (label, icon, onClick, isDanger = false) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `nx-action-item${isDanger ? ' danger' : ''}`;
            btn.innerHTML = `<span class="material-symbols-rounded text-sm">${icon}</span>`;
            const sp = document.createElement('span');
            sp.textContent = label;
            btn.appendChild(sp);
            btn.addEventListener('click', () => {
                dropdown.classList.add('hidden');
                openActionMenu = null;
                onClick();
            });
            dropdown.appendChild(btn);
        };

        addItem('View Profile', 'contact_page', () => openProfileDrawer(m._id, false));
        if (m._id === currentUserId) {
            addItem('Edit My Profile', 'tune', () => openProfileDrawer(m._id, true));
        }
        if (isAdmin) {
            addItem('Manage Employee', 'edit_square', () => openProfileDrawer(m._id, true));
            if (m._id !== currentUserId) {
                addItem('Deactivate / Remove', 'person_off', () => handleDeactivateOrRemove(m), true);
            }
        }

        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            if (openActionMenu && openActionMenu !== menuWrap) {
                openActionMenu.querySelector('.nx-action-dropdown')?.classList.add('hidden');
            }
            dropdown.classList.toggle('hidden');
            openActionMenu = dropdown.classList.contains('hidden') ? null : menuWrap;
        });

        menuWrap.append(trigger, dropdown);
        tdAct.appendChild(menuWrap);

        tr.append(tdMember, tdDeptDesig, tdRole, tdAvail, tdTasks, tdJoin, tdAct);
        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.appendChild(table);
}

async function handleDeactivateOrRemove(member) {
    if (!confirm(`Deactivate or remove ${member.name}? Historical task and activity records will be preserved.`)) return;
    try {
        const res = await apiFetch(`/api/team/members/${member._id}`, { method: 'DELETE' });
        notify(res.message);
        await Promise.all([loadMembers(), loadOverview(), loadReferenceData()]);
    } catch (err) {
        alert(err.message);
    }
}

// ============================================================================
// RIGHT-SIDE EMPLOYEE PROFILE DRAWER
// ============================================================================

function setupDrawerControls() {
    const backdrop = document.getElementById('profileDrawerBackdrop');
    document.getElementById('closeProfileDrawerBtn')?.addEventListener('click', () => {
        backdrop.classList.add('hidden');
    });
    backdrop?.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !backdrop.classList.contains('hidden')) {
            backdrop.classList.add('hidden');
        }
    });
}

let currentDrawerData = null;
let currentDrawerTab = 'overview';
let currentDrawerEditMode = false;

window.openProfileDrawer = openProfileDrawer;
async function openProfileDrawer(memberId, startInEditMode = false) {
    const backdrop = document.getElementById('profileDrawerBackdrop');
    const body = document.getElementById('drawerBody');
    const editBtn = document.getElementById('drawerEditToggleBtn');
    const tabsBar = document.getElementById('drawerTabsBar');

    backdrop.classList.remove('hidden');
    body.innerHTML = '<p class="text-slate-400 py-10 text-center text-[13px]">Loading profile…</p>';
    editBtn?.classList.add('hidden');
    tabsBar?.classList.add('hidden');

    try {
        const data = await apiFetch(`/api/team/members/${memberId}`);
        currentDrawerData = data;
        currentDrawerTab = 'overview';
        currentDrawerEditMode = Boolean(startInEditMode);

        const m = data.member;
        const isSelf = m._id === currentUserId;

        document.getElementById('drawerEmpName').textContent = m.name || 'Employee';
        document.getElementById('drawerEmpEmail').textContent = m.email || '';

        const avatarContainer = document.getElementById('drawerAvatar');
        avatarContainer.replaceChildren(createAvatarEl(m, 'h-[52px] w-[52px] text-base'));

        const badges = document.getElementById('drawerBadges');
        badges.replaceChildren();
        const roleEl = document.createElement('span');
        roleEl.className = `badge ${m.role === 'Admin' ? 'badge-purple' : 'badge-emerald'}`;
        roleEl.textContent = m.role;
        const availEl = document.createElement('span');
        availEl.className = 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600';
        availEl.innerHTML = `<span class="nx-avail-dot ${availClass(m.availability?.status)}"></span>`;
        const avTxt = document.createElement('span');
        avTxt.textContent = m.availability?.status || 'Available';
        availEl.appendChild(avTxt);
        badges.append(roleEl, availEl);

        if (m.status === 'Deactivated') {
            const deact = document.createElement('span');
            deact.className = 'badge badge-danger';
            deact.textContent = 'Deactivated';
            badges.appendChild(deact);
        }

        if (editBtn) {
            if (isSelf || isAdmin) {
                editBtn.classList.remove('hidden');
                editBtn.innerHTML = currentDrawerEditMode
                    ? '<span class="material-symbols-rounded text-[11px]">arrow_back</span> <span>Back</span>'
                    : '<span class="material-symbols-rounded text-[11px]">edit</span> <span>Edit</span>';
                editBtn.onclick = () => {
                    currentDrawerEditMode = !currentDrawerEditMode;
                    editBtn.innerHTML = currentDrawerEditMode
                        ? '<span class="material-symbols-rounded text-[11px]">arrow_back</span> <span>Back</span>'
                        : '<span class="material-symbols-rounded text-[11px]">edit</span> <span>Edit</span>';
                    renderDrawerContent(currentDrawerData, isSelf, currentDrawerEditMode);
                };
            } else {
                editBtn.classList.add('hidden');
            }
        }

        document.querySelectorAll('[data-drawer-tab]').forEach((tabBtn) => {
            tabBtn.setAttribute('aria-selected', String(tabBtn.dataset.drawerTab === currentDrawerTab));
            tabBtn.onclick = () => {
                currentDrawerTab = tabBtn.dataset.drawerTab;
                document.querySelectorAll('[data-drawer-tab]').forEach((b) => {
                    b.setAttribute('aria-selected', String(b.dataset.drawerTab === currentDrawerTab));
                });
                renderDrawerContent(currentDrawerData, isSelf, false);
            };
        });

        renderDrawerContent(data, isSelf, currentDrawerEditMode);
    } catch (err) {
        body.innerHTML = `<p class="text-red-600 py-8 text-center text-[13px]">${err.message}</p>`;
    }
}

function renderDrawerContent(data, isSelf, editMode) {
    const body = document.getElementById('drawerBody');
    const tabsBar = document.getElementById('drawerTabsBar');
    body.replaceChildren();
    const m = data.member;

    if (editMode && (isSelf || isAdmin)) {
        tabsBar?.classList.add('hidden');
        renderDrawerEditForms(body, m, isSelf);
        return;
    }

    tabsBar?.classList.remove('hidden');

    if (currentDrawerTab === 'overview') {
        renderDrawerOverviewTab(body, data, m);
    } else if (currentDrawerTab === 'tasks') {
        renderDrawerTasksTab(body, data);
    } else if (currentDrawerTab === 'activity') {
        renderDrawerActivityTab(body, data);
    }
}

function renderDrawerOverviewTab(body, data, m) {
    const wrap = document.createElement('div');
    wrap.className = 'nx-drawer-panel space-y-6';

    // 1. Personal & Organizational Key-Value Grid
    const infoSec = document.createElement('section');
    infoSec.className = 'space-y-3';
    infoSec.innerHTML = `<h3 class="text-[14px] font-medium text-ink">Personal & organizational</h3>`;

    const grid = document.createElement('dl');
    grid.className = 'grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-[13px]';
    const fields = [
        ['Department', m.department?.name || '—'],
        ['Designation', m.designation?.title || '—'],
        ['Reporting manager', m.reportingManager?.name || '—'],
        ['Joining date', formatDate(m.joiningDate)]
    ];
    for (const [label, val] of fields) {
        const item = document.createElement('div');
        const dt = document.createElement('dt');
        dt.className = 'text-[12px] text-slate-400';
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.className = val === '—' ? 'text-slate-400 mt-0.5' : 'text-ink mt-0.5';
        dd.textContent = val;
        item.append(dt, dd);
        grid.appendChild(item);
    }
    infoSec.appendChild(grid);

    if (m.bio) {
        const bioWrap = document.createElement('div');
        bioWrap.className = 'pt-2';
        const bioLabel = document.createElement('div');
        bioLabel.className = 'text-[12px] text-slate-400 mb-1';
        bioLabel.textContent = 'Bio';
        const bioP = document.createElement('p');
        bioP.className = 'text-[13px] text-slate-600 leading-relaxed';
        bioP.textContent = m.bio;
        bioWrap.append(bioLabel, bioP);
        infoSec.appendChild(bioWrap);
    }
    wrap.appendChild(infoSec);

    // 2. Skills & Expertise
    const skillSec = document.createElement('section');
    skillSec.className = 'pt-5 border-t border-slate-100 space-y-2.5';
    const skTitle = document.createElement('h3');
    skTitle.className = 'text-[14px] font-medium text-ink';
    skTitle.textContent = 'Skills & expertise';
    const skWrap = document.createElement('div');
    skWrap.className = 'flex flex-wrap gap-1.5';
    if ((m.skills || []).length) {
        for (const s of m.skills) {
            const chip = document.createElement('span');
            chip.className = 'rounded-md border border-slate-200/80 bg-slate-50/70 text-slate-700 px-2 py-0.5 text-[12px]';
            chip.textContent = s.level ? `${s.name} · ${s.level}` : s.name;
            skWrap.appendChild(chip);
        }
    } else {
        skWrap.innerHTML = '<span class="text-[12.5px] text-slate-400">No skills added yet.</span>';
    }
    skillSec.append(skTitle, skWrap);
    wrap.appendChild(skillSec);

    // 3. Workspace Memberships (compact clickable list with folder icons)
    const wsSec = document.createElement('section');
    wsSec.className = 'pt-5 border-t border-slate-100 space-y-2';
    const wsTitle = document.createElement('h3');
    wsTitle.className = 'text-[14px] font-medium text-ink';
    wsTitle.textContent = 'Workspaces';
    wsSec.appendChild(wsTitle);

    const workspaces = data.workspaces || [];
    if (workspaces.length) {
        const wsList = document.createElement('ul');
        wsList.className = 'divide-y divide-slate-100';
        for (const w of workspaces) {
            const li = document.createElement('li');
            const link = document.createElement('a');
            link.href = '/dashboard.html#workspace';
            link.className = 'flex items-center justify-between gap-2 py-2 text-[13px] text-slate-700 hover:text-primary transition duration-150';
            const left = document.createElement('span');
            left.className = 'inline-flex items-center gap-2 min-w-0';
            left.innerHTML = '<span class="material-symbols-rounded text-slate-400 text-xs shrink-0">folder</span>';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'truncate';
            nameSpan.textContent = w.name;
            left.appendChild(nameSpan);
            const arrow = document.createElement('i');
            arrow.className = 'material-symbols-rounded text-[13px] text-slate-400 shrink-0';
            arrow.textContent = 'arrow_outward';
            link.append(left, arrow);
            li.appendChild(link);
            wsList.appendChild(li);
        }
        wsSec.appendChild(wsList);
    } else {
        const emptyWs = document.createElement('p');
        emptyWs.className = 'text-[12.5px] text-slate-400';
        emptyWs.textContent = 'No workspace memberships.';
        wsSec.appendChild(emptyWs);
    }
    wrap.appendChild(wsSec);

    body.appendChild(wrap);
}

function renderDrawerTasksTab(body, data) {
    const wrap = document.createElement('div');
    wrap.className = 'nx-drawer-panel space-y-6';

    // 1. Compact Horizontal Task Statistics Strip
    const ts = data.taskSummary || { total: 0, active: 0, completed: 0, overdue: 0 };
    const strip = document.createElement('div');
    strip.className = 'grid grid-cols-4 rounded-lg border border-slate-200/80 bg-slate-50/50 divide-x divide-slate-200/80 text-center py-2.5';
    strip.innerHTML = `
        <div class="px-2"><div class="text-[15px] font-semibold text-ink tabular-nums">${ts.total}</div><div class="text-[11px] text-slate-500">Total</div></div>
        <div class="px-2"><div class="text-[15px] font-semibold text-indigo-700 tabular-nums">${ts.active}</div><div class="text-[11px] text-slate-500">Active</div></div>
        <div class="px-2"><div class="text-[15px] font-semibold text-emerald-700 tabular-nums">${ts.completed}</div><div class="text-[11px] text-slate-500">Completed</div></div>
        <div class="px-2"><div class="text-[15px] font-semibold ${ts.overdue > 0 ? 'text-rose-600' : 'text-slate-500'} tabular-nums">${ts.overdue}</div><div class="text-[11px] text-slate-500">Overdue</div></div>
    `;
    wrap.appendChild(strip);

    // 2. Task Completion Chart (hide zero-height bars; empty state if all zero)
    const chartSec = document.createElement('section');
    chartSec.className = 'pt-5 border-t border-slate-100 space-y-2.5';
    chartSec.innerHTML = `<h3 class="text-[14px] font-medium text-ink">Completion history</h3>`;

    const hist = data.completionHistory || [];
    const totalCompletedInHist = hist.reduce((sum, h) => sum + (h.completed || 0), 0);

    if (!hist.length || totalCompletedInHist === 0) {
        const emptyChart = document.createElement('p');
        emptyChart.className = 'text-[12.5px] text-slate-400 py-3';
        emptyChart.textContent = 'No completed tasks yet.';
        chartSec.appendChild(emptyChart);
    } else {
        const maxVal = Math.max(1, ...hist.map((h) => h.completed));
        const chartBox = document.createElement('div');
        chartBox.className = 'relative pt-2';
        chartBox.innerHTML = `
            <div class="pointer-events-none absolute inset-x-0 top-2 bottom-5 flex flex-col justify-between">
                <div class="border-b border-dashed border-slate-200/80"></div>
                <div class="border-b border-dashed border-slate-200/80"></div>
                <div class="border-b border-slate-200"></div>
            </div>
        `;
        const bars = document.createElement('div');
        bars.className = 'relative grid grid-cols-6 gap-3 items-end h-20 pt-2';
        for (const h of hist) {
            const col = document.createElement('div');
            col.className = 'flex flex-col items-center gap-1.5 h-full justify-end';
            col.title = `${h.month}: ${h.completed} completed`;

            if (h.completed > 0) {
                const bar = document.createElement('div');
                bar.className = 'w-6 rounded-t bg-[#3b2fd9] hover:bg-[#2f25b8] transition-colors nx-progress-bar';
                bar.style.height = `${Math.max(4, Math.round((h.completed / maxVal) * 52))}px`;
                col.appendChild(bar);
            }

            const lbl = document.createElement('span');
            lbl.className = 'text-[11px] text-slate-400';
            lbl.textContent = h.month;
            col.appendChild(lbl);
            bars.appendChild(col);
        }
        chartBox.appendChild(bars);
        chartSec.appendChild(chartBox);
    }
    wrap.appendChild(chartSec);

    // 3. Assigned Tasks List
    const listSec = document.createElement('section');
    listSec.className = 'pt-5 border-t border-slate-100 space-y-2';
    listSec.innerHTML = `<h3 class="text-[14px] font-medium text-ink">Assigned tasks</h3>`;

    const recentTasks = data.recentTasks || [];
    if (!recentTasks.length) {
        const emptyT = document.createElement('p');
        emptyT.className = 'text-[12.5px] text-slate-400';
        emptyT.textContent = 'No assigned tasks.';
        listSec.appendChild(emptyT);
    } else {
        const ul = document.createElement('ul');
        ul.className = 'divide-y divide-slate-100';
        for (const t of recentTasks) {
            const li = document.createElement('li');
            li.className = 'py-2.5 flex items-center justify-between gap-3';
            const left = document.createElement('div');
            left.className = 'min-w-0';
            const title = document.createElement('div');
            title.className = 'text-[13px] text-ink truncate';
            title.textContent = t.title;
            const sub = document.createElement('div');
            sub.className = 'text-[11.5px] text-slate-400 truncate';
            sub.textContent = `${t.workspace?.name || 'Workspace'}${t.dueDate ? ` · Due ${formatDate(t.dueDate)}` : ''}`;
            left.append(title, sub);

            const statusPill = document.createElement('span');
            statusPill.className = 'shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600';
            statusPill.textContent = t.status;
            li.append(left, statusPill);
            ul.appendChild(li);
        }
        listSec.appendChild(ul);
    }
    wrap.appendChild(listSec);

    body.appendChild(wrap);
}

function renderDrawerActivityTab(body, data) {
    const wrap = document.createElement('div');
    wrap.className = 'nx-drawer-panel space-y-3';

    const title = document.createElement('h3');
    title.className = 'text-[14px] font-medium text-ink';
    title.textContent = 'Recent activity';
    wrap.appendChild(title);

    const acts = data.recentActivity || [];
    if (!acts.length) {
        const empty = document.createElement('p');
        empty.className = 'text-[12.5px] text-slate-400 py-3';
        empty.textContent = 'No recent activity recorded.';
        wrap.appendChild(empty);
    } else {
        const list = document.createElement('ul');
        list.className = 'divide-y divide-slate-100';
        for (const a of acts) {
            const li = document.createElement('li');
            li.className = 'py-2.5 flex items-start justify-between gap-3';
            const left = document.createElement('div');
            left.className = 'flex items-start gap-2.5 min-w-0';
            const icon = document.createElement('span');
            icon.className = 'material-symbols-rounded ms-fill text-indigo-500 text-[8px] leading-none mt-1.5 shrink-0';
            icon.textContent = 'fiber_manual_record';
            const s = document.createElement('span');
            s.className = 'text-[13px] text-slate-700 leading-snug';
            s.textContent = a.summary;
            left.append(icon, s);
            const d = document.createElement('span');
            d.className = 'text-[11.5px] text-slate-400 shrink-0';
            d.textContent = formatDate(a.createdAt);
            li.append(left, d);
            list.appendChild(li);
        }
        wrap.appendChild(list);
    }

    body.appendChild(wrap);
}

function renderDrawerEditForms(body, m, isSelf) {
    const wrap = document.createElement('div');
    wrap.className = 'nx-drawer-panel space-y-6';

    if (isSelf) {
        const selfForm = document.createElement('form');
        selfForm.className = 'space-y-3';
        selfForm.innerHTML = `<h3 class="text-[14px] font-medium text-ink">My profile & skills</h3>`;

        const skillStr = (m.skills || []).map((s) => s.name).join(', ');
        selfForm.innerHTML += `
            <div>
                <label class="form-label-regular">Avatar Image URL</label>
                <input id="editSelfAvatar" type="url" class="form-input w-full" value="${(m.avatarUrl || '').replace(/"/g, '&quot;')}" placeholder="https://...">
            </div>
            <div>
                <label class="form-label-regular">Professional Bio</label>
                <textarea id="editSelfBio" rows="2" maxlength="280" class="form-textarea w-full" placeholder="Short summary of your focus..."></textarea>
            </div>
            <div>
                <label class="form-label-regular">Availability Status</label>
                <select id="editSelfAvail" class="form-select w-full">
                    <option value="Available">Available</option>
                    <option value="Busy">Busy</option>
                    <option value="Focus Mode">Focus Mode</option>
                    <option value="On Leave">On Leave</option>
                </select>
            </div>
            <div>
                <label class="form-label-regular">Status Message (optional)</label>
                <input id="editSelfAvailMsg" type="text" maxlength="120" class="form-input w-full" value="${(m.availability?.message || '').replace(/"/g, '&quot;')}" placeholder="e.g. Deep work until 4 PM">
            </div>
            <div>
                <label class="form-label-regular">Technical Skills (comma-separated)</label>
                <input id="editSelfSkills" type="text" list="orgSkillsDatalist" class="form-input w-full" value="${skillStr.replace(/"/g, '&quot;')}" placeholder="JavaScript, Node.js, UI/UX">
                <datalist id="orgSkillsDatalist">${skillsCache.map((s) => `<option value="${s.name}">`).join('')}</datalist>
            </div>
            <button type="submit" class="btn btn-primary w-full py-2">Save My Profile</button>
        `;
        selfForm.querySelector('#editSelfBio').value = m.bio || '';
        selfForm.querySelector('#editSelfAvail').value = m.availability?.status || 'Available';

        selfForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const skills = selfForm.querySelector('#editSelfSkills').value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
                .map((name) => ({ name, level: 'Intermediate' }));

            try {
                await apiFetch('/api/team/members/me', {
                    method: 'PATCH',
                    body: JSON.stringify({
                        avatarUrl: selfForm.querySelector('#editSelfAvatar').value.trim(),
                        bio: selfForm.querySelector('#editSelfBio').value.trim(),
                        availability: {
                            status: selfForm.querySelector('#editSelfAvail').value,
                            message: selfForm.querySelector('#editSelfAvailMsg').value.trim()
                        },
                        skills
                    })
                });
                notify('Profile updated.');
                await Promise.all([loadMembers(), loadOverview(), loadReferenceData()]);
                openProfileDrawer(m._id, false);
            } catch (err) {
                alert(err.message);
            }
        });
        wrap.appendChild(selfForm);
    }

    if (isAdmin) {
        const adminForm = document.createElement('form');
        adminForm.className = `${isSelf ? 'pt-5 border-t border-slate-100 ' : ''}space-y-3`;
        adminForm.innerHTML = `<h3 class="text-[14px] font-medium text-ink">Administrative settings</h3>`;

        const deptOpts = ['<option value="">Unassigned</option>', ...departmentsCache.map((d) => `<option value="${d._id}">${d.name}</option>`)].join('');
        const desigOpts = ['<option value="">Unassigned</option>', ...designationsCache.map((d) => `<option value="${d._id}">${d.title}</option>`)].join('');
        const mgrOpts = ['<option value="">None</option>', ...orgUsersCache.filter((u) => u._id !== m._id).map((u) => `<option value="${u._id}">${u.name}</option>`)].join('');

        adminForm.innerHTML += `
            <div>
                <label class="form-label-regular">Full Name</label>
                <input id="admEditName" type="text" required class="form-input w-full" value="${(m.name || '').replace(/"/g, '&quot;')}">
            </div>
            <div class="grid grid-cols-2 gap-2">
                <div>
                    <label class="form-label-regular">Department</label>
                    <select id="admEditDept" class="form-select w-full">${deptOpts}</select>
                </div>
                <div>
                    <label class="form-label-regular">Designation</label>
                    <select id="admEditDesig" class="form-select w-full">${desigOpts}</select>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-2">
                <div>
                    <label class="form-label-regular">Reporting Manager</label>
                    <select id="admEditMgr" class="form-select w-full">${mgrOpts}</select>
                </div>
                <div>
                    <label class="form-label-regular">Organization Role</label>
                    <select id="admEditRole" class="form-select w-full">
                        <option value="Member">Member</option>
                        <option value="Admin">Admin</option>
                    </select>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-2">
                <div>
                    <label class="form-label-regular">Weekly Capacity (hrs)</label>
                    <input id="admEditCap" type="number" min="1" max="168" class="form-input w-full" value="${m.weeklyCapacityHours || 40}">
                </div>
                <div>
                    <label class="form-label-regular">Account Status</label>
                    <select id="admEditStatus" class="form-select w-full">
                        <option value="Active">Active</option>
                        <option value="Deactivated">Deactivated</option>
                    </select>
                </div>
            </div>
            <button type="submit" class="btn btn-primary w-full py-2">Save Admin Changes</button>
        `;

        adminForm.querySelector('#admEditDept').value = m.department?._id || '';
        adminForm.querySelector('#admEditDesig').value = m.designation?._id || '';
        adminForm.querySelector('#admEditMgr').value = m.reportingManager?._id || '';
        adminForm.querySelector('#admEditRole').value = m.role || 'Member';
        adminForm.querySelector('#admEditStatus').value = m.status || 'Active';

        adminForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                await apiFetch(`/api/team/members/${m._id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                        name: adminForm.querySelector('#admEditName').value.trim(),
                        departmentId: adminForm.querySelector('#admEditDept').value || null,
                        designationId: adminForm.querySelector('#admEditDesig').value || null,
                        reportingManagerId: adminForm.querySelector('#admEditMgr').value || null,
                        role: adminForm.querySelector('#admEditRole').value,
                        weeklyCapacityHours: Number(adminForm.querySelector('#admEditCap').value) || 40,
                        status: adminForm.querySelector('#admEditStatus').value
                    })
                });
                notify('Employee updated.');
                await Promise.all([loadMembers(), loadOverview(), loadReferenceData()]);
                openProfileDrawer(m._id, false);
            } catch (err) {
                alert(err.message);
            }
        });
        wrap.appendChild(adminForm);
    }
    body.appendChild(wrap);
}

// ============================================================================
// TAB 2: DEPARTMENTS & HIERARCHY
// ============================================================================

function setupDepartmentControls() {
    const cardsBtn = document.getElementById('deptViewCardsBtn');
    const hierBtn = document.getElementById('deptViewHierarchyBtn');
    const grid = document.getElementById('departmentsGrid');
    const hier = document.getElementById('hierarchyContainer');

    cardsBtn?.addEventListener('click', () => {
        cardsBtn.className = 'px-3 py-1.5 rounded-md bg-white text-ink shadow-xs';
        hierBtn.className = 'px-3 py-1.5 rounded-md text-slate-500 hover:text-ink';
        grid.classList.remove('hidden');
        hier.classList.add('hidden');
        loadDepartments();
    });

    hierBtn?.addEventListener('click', () => {
        hierBtn.className = 'px-3 py-1.5 rounded-md bg-white text-ink shadow-xs';
        cardsBtn.className = 'px-3 py-1.5 rounded-md text-slate-500 hover:text-ink';
        hier.classList.remove('hidden');
        grid.classList.add('hidden');
        loadHierarchy();
    });

    // Department Modal
    const deptModal = document.getElementById('deptModal');
    document.getElementById('openNewDeptModalBtn')?.addEventListener('click', () => {
        document.getElementById('editDeptId').value = '';
        document.getElementById('deptModalTitle').textContent = 'New Department';
        document.getElementById('deptForm').reset();
        showAppDialog(deptModal, '#deptNameInput');
    });
    document.getElementById('closeDeptModalBtn')?.addEventListener('click', () => closeAppDialog(deptModal));

    document.getElementById('deptForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('editDeptId').value;
        const payload = {
            name: document.getElementById('deptNameInput').value.trim(),
            description: document.getElementById('deptDescInput').value.trim(),
            icon: document.getElementById('deptIconInput').value,
            color: document.getElementById('deptColorInput').value,
            managerId: document.getElementById('deptManagerInput').value || null
        };
        try {
            await apiFetch(id ? `/api/departments/${id}` : '/api/departments', {
                method: id ? 'PATCH' : 'POST',
                body: JSON.stringify(payload)
            });
            closeAppDialog(deptModal);
            notify(id ? 'Department updated.' : 'Department created.');
            await Promise.all([loadReferenceData(), loadDepartments(), loadOverview()]);
        } catch (err) {
            alert(err.message);
        }
    });

    // Dept Detail Modal
    const detailModal = document.getElementById('deptDetailModal');
    document.getElementById('closeDeptDetailBtn')?.addEventListener('click', () => closeAppDialog(detailModal));

    // Designations Modal
    const desigModal = document.getElementById('designationsModal');
    document.getElementById('openDesignationsModalBtn')?.addEventListener('click', () => {
        renderDesignationsList();
        showAppDialog(desigModal, '#newDesigTitle');
    });
    document.getElementById('closeDesignationsModalBtn')?.addEventListener('click', () => closeAppDialog(desigModal));

    document.getElementById('addDesigForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('newDesigTitle').value.trim();
        if (!title) return;
        try {
            await apiFetch('/api/departments/designations', {
                method: 'POST',
                body: JSON.stringify({ title })
            });
            document.getElementById('newDesigTitle').value = '';
            await loadReferenceData();
            renderDesignationsList();
            notify('Designation added.');
        } catch (err) {
            alert(err.message);
        }
    });
}

function renderDesignationsList() {
    const list = document.getElementById('designationsList');
    list.replaceChildren();
    for (const d of designationsCache) {
        const row = document.createElement('div');
        row.className = 'py-2 flex items-center justify-between';
        const span = document.createElement('span');
        span.className = 'font-medium text-ink';
        span.textContent = d.title;
        row.appendChild(span);
        if (isAdmin) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'text-slate-400 hover:text-red-600';
            del.innerHTML = '<span class="material-symbols-rounded">delete</span>';
            del.addEventListener('click', async () => {
                await apiFetch(`/api/departments/designations/${d._id}`, { method: 'DELETE' });
                await loadReferenceData();
                renderDesignationsList();
            });
            row.appendChild(del);
        }
        list.appendChild(row);
    }
}

async function loadDepartments() {
    const grid = document.getElementById('departmentsGrid');
    try {
        const data = await apiFetch('/api/departments');
        const depts = data.departments || [];
        departmentsCache = depts;
        grid.replaceChildren();

        if (!depts.length) {
            renderEmptyState(grid, 'No departments created yet', 'Group team members into Engineering, Design, Operations, and more.', 'organize');
            return;
        }

        for (const dept of depts) {
            const card = document.createElement('div');
            card.className = 'rounded-xl border border-slate-200 bg-white p-4 space-y-3 hover:border-indigo-200 transition cursor-pointer';
            card.addEventListener('click', () => openDepartmentDetail(dept._id));

            const header = document.createElement('div');
            header.className = 'flex items-start justify-between gap-2';
            const left = document.createElement('div');
            left.className = 'flex items-center gap-2.5';
            const iconBox = document.createElement('span');
            iconBox.className = 'h-9 w-9 rounded-lg flex items-center justify-center text-white text-sm shrink-0';
            iconBox.style.backgroundColor = dept.color || '#3b2fd9';
            const deptIcons = { 'bi-code-slash': 'code', 'bi-palette': 'palette', 'bi-megaphone': 'campaign', 'bi-gear': 'settings', 'bi-people': 'group', 'bi-diagram-3': 'account_tree' };
            const iconName = deptIcons[dept.icon] || dept.icon || 'account_tree';
            iconBox.innerHTML = `<span class="material-symbols-rounded text-base">${iconName}</span>`;
            const titleWrap = document.createElement('div');
            const nameEl = document.createElement('h3');
            nameEl.className = 'font-semibold text-sm text-ink';
            nameEl.textContent = dept.name;
            const mgrEl = document.createElement('p');
            mgrEl.className = 'text-[11px] text-slate-500';
            mgrEl.textContent = dept.manager ? `Lead: ${dept.manager.name}` : 'No manager assigned';
            titleWrap.append(nameEl, mgrEl);
            left.append(iconBox, titleWrap);
            header.appendChild(left);

            const stats = document.createElement('div');
            stats.className = 'grid grid-cols-3 gap-2 text-center text-[11px] bg-slate-50 rounded-lg p-2';
            stats.innerHTML = `
                <div><strong class="block text-sm text-ink">${dept.memberCount || 0}</strong><span class="text-slate-500">Members</span></div>
                <div><strong class="block text-sm text-ink">${(dept.workspaces || []).length}</strong><span class="text-slate-500">Workspaces</span></div>
                <div><strong class="block text-sm text-indigo-700">${dept.activeTaskCount || 0}</strong><span class="text-slate-500">Active Tasks</span></div>
            `;

            const progWrap = document.createElement('div');
            progWrap.innerHTML = `
                <div class="flex justify-between text-[11px] text-slate-500 mb-1">
                    <span>Task Completion</span><span>${dept.completionRate || 0}%</span>
                </div>
                <div class="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                    <div class="h-full bg-emerald-500 nx-progress-bar" style="width:${dept.completionRate || 0}%"></div>
                </div>
            `;

            card.append(header, stats, progWrap);
            grid.appendChild(card);
        }
    } catch (err) {
        grid.innerHTML = `<div class="col-span-full text-xs text-red-600 p-4">${err.message}</div>`;
    }
}

async function openDepartmentDetail(deptId) {
    const modal = document.getElementById('deptDetailModal');
    const body = document.getElementById('deptDetailBody');
    body.innerHTML = '<p class="text-slate-500 py-4 text-center">Loading details…</p>';
    showAppDialog(modal, '#closeDeptDetailBtn');

    try {
        const data = await apiFetch(`/api/departments/${deptId}`);
        const { department, members, workspaces, taskSummary } = data;
        document.getElementById('deptDetailTitle').textContent = department.name;
        body.replaceChildren();

        if (department.description) {
            const desc = document.createElement('p');
            desc.className = 'text-slate-600';
            desc.textContent = department.description;
            body.appendChild(desc);
        }

        const metrics = document.createElement('div');
        metrics.className = 'grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-center';
        metrics.innerHTML = `
            <div><strong class="block text-sm text-ink">${members.length}</strong><span class="text-slate-500">Members</span></div>
            <div><strong class="block text-sm text-ink">${workspaces.length}</strong><span class="text-slate-500">Workspaces</span></div>
            <div><strong class="block text-sm text-indigo-700">${taskSummary.active}</strong><span class="text-slate-500">Active Tasks</span></div>
        `;
        body.appendChild(metrics);

        if (isAdmin) {
            const addRow = document.createElement('div');
            addRow.className = 'flex gap-2 items-center';
            const sel = document.createElement('select');
            sel.className = 'form-select flex-1 text-xs';
            sel.innerHTML = '<option value="">Add employee to department…</option>' +
                orgUsersCache.filter((u) => !members.some((m) => m._id === u._id)).map((u) => `<option value="${u._id}">${u.name}</option>`).join('');
            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'btn btn-primary text-xs px-3 py-1.5';
            addBtn.textContent = 'Add';
            addBtn.addEventListener('click', async () => {
                if (!sel.value) return;
                await apiFetch(`/api/departments/${deptId}/members`, {
                    method: 'POST',
                    body: JSON.stringify({ userId: sel.value, action: 'add' })
                });
                notify('Member assigned to department.');
                await Promise.all([loadDepartments(), loadReferenceData()]);
                openDepartmentDetail(deptId);
            });
            addRow.append(sel, addBtn);
            body.appendChild(addRow);
        }

        const memList = document.createElement('div');
        memList.className = 'space-y-1.5 max-h-48 overflow-y-auto';
        for (const m of members) {
            const row = document.createElement('div');
            row.className = 'flex items-center justify-between rounded-lg border border-slate-100 px-2.5 py-1.5';
            const left = document.createElement('div');
            left.className = 'flex items-center gap-2';
            left.appendChild(createAvatarEl(m, 'h-6 w-6 text-[10px]'));
            const nm = document.createElement('span');
            nm.className = 'font-medium text-ink';
            nm.textContent = `${m.name}${m.designation?.title ? ` · ${m.designation.title}` : ''}`;
            left.appendChild(nm);
            row.appendChild(left);
            if (isAdmin) {
                const rm = document.createElement('button');
                rm.type = 'button';
                rm.className = 'text-slate-400 hover:text-red-600';
                rm.innerHTML = '<span class="material-symbols-rounded">close</span>';
                rm.addEventListener('click', async () => {
                    await apiFetch(`/api/departments/${deptId}/members`, {
                        method: 'POST',
                        body: JSON.stringify({ userId: m._id, action: 'remove' })
                    });
                    await Promise.all([loadDepartments(), loadReferenceData()]);
                    openDepartmentDetail(deptId);
                });
                row.appendChild(rm);
            }
            memList.appendChild(row);
        }
        body.appendChild(memList);

        if (isAdmin) {
            const footer = document.createElement('div');
            footer.className = 'flex justify-between pt-3 border-t border-slate-100';
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'btn btn-secondary text-xs px-3 py-1.5';
            editBtn.textContent = 'Edit Department';
            editBtn.addEventListener('click', () => {
                closeAppDialog(modal);
                document.getElementById('editDeptId').value = department._id;
                document.getElementById('deptModalTitle').textContent = 'Edit Department';
                document.getElementById('deptNameInput').value = department.name;
                document.getElementById('deptDescInput').value = department.description || '';
                document.getElementById('deptIconInput').value = department.icon || 'bi-diagram-3';
                document.getElementById('deptColorInput').value = department.color || '#3b2fd9';
                document.getElementById('deptManagerInput').value = department.manager?._id || '';
                showAppDialog(document.getElementById('deptModal'), '#deptNameInput');
            });

            const archBtn = document.createElement('button');
            archBtn.type = 'button';
            archBtn.className = 'text-xs font-semibold text-red-600 hover:underline';
            archBtn.textContent = 'Remove Department';
            archBtn.addEventListener('click', async () => {
                if (!confirm(`Remove "${department.name}"? Employees and tasks will not be deleted.`)) return;
                await apiFetch(`/api/departments/${deptId}`, { method: 'DELETE' });
                closeAppDialog(modal);
                notify('Department removed.');
                await Promise.all([loadDepartments(), loadReferenceData(), loadOverview()]);
            });
            footer.append(editBtn, archBtn);
            body.appendChild(footer);
        }
    } catch (err) {
        body.innerHTML = `<p class="text-red-600">${err.message}</p>`;
    }
}

async function loadHierarchy() {
    const container = document.getElementById('hierarchyContainer');
    try {
        const data = await apiFetch('/api/team/hierarchy');
        container.replaceChildren();

        const orgHeader = document.createElement('div');
        orgHeader.className = 'rounded-xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 flex items-center justify-between';
        orgHeader.innerHTML = `
            <div class="flex items-center gap-2.5">
                <span class="material-symbols-rounded text-indigo-700 text-lg">apartment</span>
                <div>
                    <strong class="text-sm text-ink">${data.organization?.orgName || 'Organization'}</strong>
                    <span class="block text-[11px] text-slate-500">Root Organization Structure</span>
                </div>
            </div>
        `;
        container.appendChild(orgHeader);

        const treeGrid = document.createElement('div');
        treeGrid.className = 'grid grid-cols-1 md:grid-cols-2 gap-3';
        for (const dept of (data.departments || [])) {
            const card = document.createElement('div');
            card.className = 'rounded-xl border border-slate-200 bg-white p-4 space-y-2.5 text-xs';
            card.innerHTML = `<div class="font-semibold text-sm text-ink flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full" style="background:${dept.color || '#3b2fd9'}"></span>${dept.name}</div>`;

            if (dept.manager) {
                const mgr = document.createElement('div');
                mgr.className = 'rounded-lg bg-indigo-50/70 px-2.5 py-1.5 font-medium text-indigo-900';
                mgr.textContent = `Manager: ${dept.manager.name}`;
                card.appendChild(mgr);
            }
            if ((dept.teamLeads || []).length) {
                const leads = document.createElement('div');
                leads.className = 'pl-3 border-l-2 border-indigo-200 space-y-1';
                for (const l of dept.teamLeads) {
                    const el = document.createElement('div');
                    el.className = 'text-slate-700 font-medium';
                    el.textContent = `Lead: ${l.name}${l.designation?.title ? ` (${l.designation.title})` : ''}`;
                    leads.appendChild(el);
                }
                card.appendChild(leads);
            }
            if ((dept.members || []).length) {
                const mems = document.createElement('div');
                mems.className = 'pl-5 border-l-2 border-slate-200 space-y-1 text-slate-600';
                for (const mem of dept.members) {
                    const el = document.createElement('div');
                    el.textContent = `${mem.name}${mem.designation?.title ? ` · ${mem.designation.title}` : ''}`;
                    mems.appendChild(el);
                }
                card.appendChild(mems);
            }
            treeGrid.appendChild(card);
        }
        container.appendChild(treeGrid);
    } catch (err) {
        container.innerHTML = `<p class="text-xs text-red-600">${err.message}</p>`;
    }
}

// ============================================================================
// TAB 3: WORKLOAD (ADMIN)
// ============================================================================

function setupWorkloadControls() {
    for (const id of ['wlDeptFilter', 'wlWorkspaceFilter', 'wlPriorityFilter', 'wlAvailFilter', 'wlSortSelect']) {
        document.getElementById(id)?.addEventListener('change', loadWorkload);
    }
}

async function loadWorkload() {
    const list = document.getElementById('workloadList');
    const [sortBy, sortOrder] = (document.getElementById('wlSortSelect')?.value || 'activeTasks:desc').split(':');
    const params = new URLSearchParams({
        department: document.getElementById('wlDeptFilter')?.value || 'ALL',
        workspace: document.getElementById('wlWorkspaceFilter')?.value || 'ALL',
        priority: document.getElementById('wlPriorityFilter')?.value || 'ALL',
        availability: document.getElementById('wlAvailFilter')?.value || 'ALL',
        sortBy,
        sortOrder
    });

    try {
        const data = await apiFetch(`/api/team/workload?${params.toString()}`);
        const rows = data.workload || [];
        list.replaceChildren();

        if (!rows.length) {
            renderEmptyState(list, 'No workload data matching filters', 'Adjust filters to view employee task distribution.', 'organize');
            return;
        }

        const maxTasks = Math.max(1, ...rows.map((r) => r.totalActive));

        for (const r of rows) {
            const card = document.createElement('div');
            card.className = 'px-4 py-3 flex flex-col md:flex-row md:items-center gap-4 text-xs hover:bg-slate-50/60 transition-colors';

            const left = document.createElement('div');
            left.className = 'flex items-center gap-2.5 md:w-64 shrink-0';
            left.appendChild(createAvatarEl(r));
            const info = document.createElement('div');
            info.className = 'min-w-0';
            const nm = document.createElement('div');
            nm.className = 'font-semibold text-ink truncate';
            nm.textContent = r.name;
            const sub = document.createElement('div');
            sub.className = 'text-[11px] text-slate-500 truncate';
            sub.textContent = `${r.department?.name || 'No Dept'} · ${r.availability?.status || 'Available'}`;
            info.append(nm, sub);
            left.appendChild(info);

            // Horizontal Stacked Bar
            const barCol = document.createElement('div');
            barCol.className = 'flex-1 space-y-1.5';
            const total = Math.max(1, r.totalActive);
            const scalePct = Math.min(100, Math.round((r.totalActive / maxTasks) * 100));
            const todoPct = Math.round((r.toDo / total) * scalePct);
            const progPct = Math.round((r.inProgress / total) * scalePct);
            const revPct = Math.round((r.inReview / total) * scalePct);

            const track = document.createElement('div');
            track.className = 'h-3 w-full rounded-full bg-slate-100 overflow-hidden flex';
            track.innerHTML = `
                <div class="bg-slate-400 nx-progress-bar" style="width:${todoPct}%" title="To Do: ${r.toDo}"></div>
                <div class="bg-indigo-600 nx-progress-bar" style="width:${progPct}%" title="In Progress: ${r.inProgress}"></div>
                <div class="bg-purple-500 nx-progress-bar" style="width:${revPct}%" title="In Review: ${r.inReview}"></div>
            `;

            const counts = document.createElement('div');
            counts.className = 'flex flex-wrap gap-3 text-[11px] text-slate-600';
            counts.innerHTML = `
                <span><strong>${r.totalActive}</strong> active</span>
                <span>To Do: ${r.toDo}</span>
                <span>In Progress: ${r.inProgress}</span>
                ${r.inReview ? `<span>In Review: ${r.inReview}</span>` : ''}
                ${r.overdue ? `<span class="text-rose-600 font-semibold">Overdue: ${r.overdue}</span>` : ''}
                ${r.highPriority ? `<span class="text-amber-600 font-semibold">High: ${r.highPriority}</span>` : ''}
                ${r.utilizationPct !== null ? `<span class="text-indigo-700 font-semibold">Est. Load: ${r.estimatedHours}h / ${r.weeklyCapacityHours}h (${r.utilizationPct}%)</span>` : ''}
            `;
            barCol.append(track, counts);

            const right = document.createElement('div');
            right.className = 'flex items-center gap-2 shrink-0';
            const reassign = document.createElement('a');
            reassign.href = '/dashboard.html#workspace';
            reassign.className = 'btn btn-secondary text-[11px] px-2.5 py-1';
            reassign.textContent = 'Manage Tasks';
            right.appendChild(reassign);

            card.append(left, barCol, right);
            list.appendChild(card);
        }
    } catch (err) {
        list.innerHTML = `<p class="text-xs text-red-600 p-4">${err.message}</p>`;
    }
}

// ============================================================================
// TAB 4: INVITATIONS & PROVISIONING (ADMIN)
// ============================================================================

function setupInvitationControls() {
    const modal = document.getElementById('inviteModal');
    const modeInvite = document.getElementById('modeInviteTab');
    const modeProv = document.getElementById('modeProvisionTab');
    let isProvisionMode = false;

    const setMode = (provision) => {
        isProvisionMode = provision;
        modeInvite.className = provision ? 'flex-1 py-1.5 rounded-md text-slate-500' : 'flex-1 py-1.5 rounded-md bg-white text-ink shadow-xs';
        modeProv.className = provision ? 'flex-1 py-1.5 rounded-md bg-white text-ink shadow-xs' : 'flex-1 py-1.5 rounded-md text-slate-500';
        document.getElementById('provisionNameGroup').classList.toggle('hidden', !provision);
        document.getElementById('provisionPasswordGroup').classList.toggle('hidden', !provision);
        document.getElementById('invDesigGroup').classList.toggle('hidden', provision);
        document.getElementById('invEmpDept').parentElement.classList.toggle('hidden', provision);
        document.getElementById('invSubmitBtn').textContent = provision ? 'Provision Account' : 'Send Invitation';
    };

    modeInvite?.addEventListener('click', () => setMode(false));
    modeProv?.addEventListener('click', () => setMode(true));

    const openInvite = () => {
        setMode(false);
        document.getElementById('inviteModalMsg').classList.add('hidden');
        document.getElementById('inviteMemberForm').reset();
        showAppDialog(modal, '#invEmpEmail');
    };

    document.getElementById('openInviteModalBtn')?.addEventListener('click', openInvite);
    document.getElementById('invTabInviteBtn')?.addEventListener('click', openInvite);
    document.getElementById('closeInviteModalBtn')?.addEventListener('click', () => closeAppDialog(modal));
    document.getElementById('invStatusFilter')?.addEventListener('change', loadInvitations);

    document.getElementById('inviteMemberForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msg = document.getElementById('inviteModalMsg');
        msg.classList.add('hidden');

        const email = document.getElementById('invEmpEmail').value.trim();
        const role = document.getElementById('invEmpRole').value;

        try {
            if (isProvisionMode) {
                const name = document.getElementById('invEmpName').value.trim();
                const password = document.getElementById('invEmpPassword').value;
                await apiFetch('/api/auth/provision', {
                    method: 'POST',
                    body: JSON.stringify({ name, email, password, role })
                });
                notify('Employee provisioned successfully.');
            } else {
                await apiFetch('/api/invitations', {
                    method: 'POST',
                    body: JSON.stringify({
                        email,
                        role,
                        departmentId: document.getElementById('invEmpDept').value || null,
                        designationId: document.getElementById('invEmpDesig').value || null
                    })
                });
                notify('Invitation sent.');
            }
            closeAppDialog(modal);
            await Promise.all([loadOverview(), loadMembers(), loadReferenceData()]);
            if (activeTab === 'invitations') loadInvitations();
        } catch (err) {
            msg.className = 'text-xs text-center font-medium text-red-600';
            msg.textContent = err.message;
            msg.classList.remove('hidden');
        }
    });
}

async function loadInvitations() {
    const container = document.getElementById('invitationsTableContainer');
    const status = document.getElementById('invStatusFilter')?.value || 'ALL';
    try {
        const data = await apiFetch(`/api/invitations?status=${encodeURIComponent(status)}`);
        const invites = data.invitations || [];
        container.replaceChildren();

        if (!invites.length) {
            renderEmptyState(container, 'No invitations found', 'Invite new teammates using the Send Invitation button.', 'organize');
            return;
        }

        const table = document.createElement('table');
        table.className = 'w-full text-left border-collapse text-xs';
        table.innerHTML = `
            <thead class="bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                    <th class="px-4 py-2.5">Email</th>
                    <th class="px-3 py-2.5">Role</th>
                    <th class="px-3 py-2.5">Department</th>
                    <th class="px-3 py-2.5">Invited By</th>
                    <th class="px-3 py-2.5">Sent</th>
                    <th class="px-3 py-2.5">Expires</th>
                    <th class="px-3 py-2.5">Status</th>
                    <th class="px-3 py-2.5 text-right">Actions</th>
                </tr>
            </thead>
        `;
        const tbody = document.createElement('tbody');
        tbody.className = 'divide-y divide-slate-100';

        for (const inv of invites) {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td class="px-4 py-2.5 font-medium text-ink"></td>
                <td class="px-3 py-2.5"></td>
                <td class="px-3 py-2.5 text-slate-600"></td>
                <td class="px-3 py-2.5 text-slate-600"></td>
                <td class="px-3 py-2.5 text-slate-500">${formatDate(inv.createdAt)}</td>
                <td class="px-3 py-2.5 text-slate-500">${formatDate(inv.expiresAt)}</td>
                <td class="px-3 py-2.5"></td>
                <td class="px-3 py-2.5 text-right space-x-2"></td>
            `;
            tr.children[0].textContent = inv.email;
            tr.children[1].textContent = inv.role;
            tr.children[2].textContent = inv.department?.name || '—';
            tr.children[3].textContent = inv.invitedBy?.name || 'Admin';

            const stBadge = document.createElement('span');
            const stMap = {
                Pending: 'bg-amber-50 text-amber-700',
                Accepted: 'bg-emerald-50 text-emerald-700',
                Expired: 'bg-slate-100 text-slate-600',
                Revoked: 'bg-rose-50 text-rose-700'
            };
            stBadge.className = `inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${stMap[inv.status] || 'bg-slate-100'}`;
            stBadge.textContent = inv.status;
            tr.children[6].appendChild(stBadge);

            if (inv.status === 'Pending' || inv.status === 'Expired') {
                const resend = document.createElement('button');
                resend.type = 'button';
                resend.className = 'font-semibold text-primary hover:underline';
                resend.textContent = inv.status === 'Expired' ? 'Replace' : 'Resend';
                resend.addEventListener('click', async () => {
                    await apiFetch(`/api/invitations/${inv._id}/resend`, { method: 'POST' });
                    notify('Invitation resent.');
                    loadInvitations();
                });
                tr.children[7].appendChild(resend);
            }
            if (inv.status === 'Pending') {
                const revoke = document.createElement('button');
                revoke.type = 'button';
                revoke.className = 'font-semibold text-red-600 hover:underline';
                revoke.textContent = 'Revoke';
                revoke.addEventListener('click', async () => {
                    await apiFetch(`/api/invitations/${inv._id}/revoke`, { method: 'PATCH' });
                    notify('Invitation revoked.');
                    await Promise.all([loadInvitations(), loadOverview()]);
                });
                tr.children[7].appendChild(revoke);
            }
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        container.appendChild(table);
    } catch (err) {
        container.innerHTML = `<p class="p-4 text-xs text-red-600">${err.message}</p>`;
    }
}

// ============================================================================
// TAB 5: ACTIVITY TIMELINE
// ============================================================================

function setupActivityControls() {
    for (const id of ['actEmployeeFilter', 'actTypeFilter', 'actFromDate', 'actToDate']) {
        document.getElementById(id)?.addEventListener('change', loadActivity);
    }
}

async function loadActivity() {
    const list = document.getElementById('activityTimelineList');
    const params = new URLSearchParams({
        employee: document.getElementById('actEmployeeFilter')?.value || 'ALL',
        eventType: document.getElementById('actTypeFilter')?.value || 'ALL',
        from: document.getElementById('actFromDate')?.value || '',
        to: document.getElementById('actToDate')?.value || ''
    });

    try {
        const data = await apiFetch(`/api/team/activity?${params.toString()}`);
        const acts = data.activities || [];
        list.replaceChildren();

        if (!acts.length) {
            renderEmptyState(list, 'No activity recorded yet', 'Team updates, assignments, and announcements will appear here.', 'finish');
            return;
        }

        for (const a of acts) {
            const row = document.createElement('div');
            row.className = 'px-4 py-3 flex items-start justify-between gap-3 text-xs';
            const left = document.createElement('div');
            left.className = 'flex items-start gap-2.5';
            left.appendChild(createAvatarEl(a.actor, 'h-7 w-7 text-[10px]'));
            const textWrap = document.createElement('div');
            const summary = document.createElement('p');
            summary.className = 'text-ink font-medium';
            summary.textContent = a.summary;
            const meta = document.createElement('p');
            meta.className = 'text-[11px] text-slate-400 mt-0.5';
            meta.textContent = `${a.actor?.name || 'System'} · ${a.eventType.replace(/_/g, ' ')}`;
            textWrap.append(summary, meta);
            left.appendChild(textWrap);

            const time = document.createElement('span');
            time.className = 'text-[11px] text-slate-400 shrink-0';
            time.textContent = formatDate(a.createdAt);

            row.append(left, time);
            list.appendChild(row);
        }
    } catch (err) {
        list.innerHTML = `<p class="p-4 text-xs text-red-600">${err.message}</p>`;
    }
}

// ============================================================================
// TAB 6: ANNOUNCEMENTS BOARD
// ============================================================================

function setupAnnouncementControls() {
    const modal = document.getElementById('announcementModal');
    document.getElementById('openNewAnnouncementBtn')?.addEventListener('click', () => {
        document.getElementById('announcementForm').reset();
        document.getElementById('annTargetDeptWrap').classList.add('hidden');
        document.getElementById('annTargetWsWrap').classList.add('hidden');
        showAppDialog(modal, '#annTitle');
    });
    document.getElementById('closeAnnModalBtn')?.addEventListener('click', () => closeAppDialog(modal));

    document.getElementById('annAudience')?.addEventListener('change', (e) => {
        document.getElementById('annTargetDeptWrap').classList.toggle('hidden', e.target.value !== 'department');
        document.getElementById('annTargetWsWrap').classList.toggle('hidden', e.target.value !== 'workspace');
    });

    document.getElementById('annUnreadOnly')?.addEventListener('change', loadAnnouncements);

    document.getElementById('announcementForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await apiFetch('/api/announcements', {
                method: 'POST',
                body: JSON.stringify({
                    title: document.getElementById('annTitle').value.trim(),
                    content: document.getElementById('annContent').value.trim(),
                    audienceType: document.getElementById('annAudience').value,
                    targetDepartment: document.getElementById('annTargetDept').value || null,
                    targetWorkspace: document.getElementById('annTargetWs').value || null,
                    priority: document.getElementById('annPriority').value,
                    pinned: document.getElementById('annPinned').checked,
                    acknowledgmentRequired: document.getElementById('annAckReq').checked
                })
            });
            closeAppDialog(modal);
            notify('Announcement published.');
            loadAnnouncements();
        } catch (err) {
            alert(err.message);
        }
    });
}

async function loadAnnouncements() {
    const list = document.getElementById('announcementsList');
    const unreadOnly = document.getElementById('annUnreadOnly')?.checked ? 'true' : 'false';
    try {
        const data = await apiFetch(`/api/announcements?unreadOnly=${unreadOnly}`);
        const items = data.announcements || [];
        list.replaceChildren();

        if (!items.length) {
            renderEmptyState(list, 'No announcements yet', 'Organization and department updates will appear here.', 'finish');
            return;
        }

        for (const a of items) {
            const card = document.createElement('article');
            card.className = `${a.pinned ? 'bg-indigo-50/20' : 'bg-white'} px-4 py-3.5 space-y-2 text-xs`;

            const top = document.createElement('div');
            top.className = 'flex flex-wrap items-start justify-between gap-2';

            const left = document.createElement('div');
            const badges = document.createElement('div');
            badges.className = 'flex flex-wrap items-center gap-1.5 mb-1';
            if (a.pinned) {
                badges.innerHTML += '<span class="rounded bg-indigo-100 text-indigo-700 px-1.5 py-0.5 text-[10px] font-semibold"><span class="material-symbols-rounded ms-fill">push_pin</span> Pinned</span>';
            }
            const prioColor = a.priority === 'Urgent' ? 'bg-rose-100 text-rose-700' : (a.priority === 'Important' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600');
            badges.innerHTML += `<span class="rounded px-1.5 py-0.5 text-[10px] font-semibold ${prioColor}">${a.priority}</span>`;
            const audLabel = a.audienceType === 'department'
                ? `Dept: ${a.targetDepartment?.name || 'Department'}`
                : (a.audienceType === 'workspace' ? `Workspace: ${a.targetWorkspace?.name || 'Workspace'}` : 'Organization-wide');
            const audEl = document.createElement('span');
            audEl.className = 'rounded bg-slate-100 text-slate-600 px-1.5 py-0.5 text-[10px] font-medium';
            audEl.textContent = audLabel;
            badges.appendChild(audEl);

            const title = document.createElement('h3');
            title.className = 'font-display text-sm font-semibold text-ink';
            title.textContent = a.title;
            left.append(badges, title);

            const meta = document.createElement('span');
            meta.className = 'text-[11px] text-slate-400';
            meta.textContent = `${a.author?.name || 'Admin'} · ${formatDate(a.publishAt || a.createdAt)}`;

            top.append(left, meta);

            const content = document.createElement('p');
            content.className = 'text-slate-700 leading-relaxed whitespace-pre-line';
            content.textContent = a.content;

            const footer = document.createElement('div');
            footer.className = 'flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100';

            const ackWrap = document.createElement('div');
            ackWrap.className = 'flex items-center gap-2';
            if (a.acknowledgedByMe) {
                ackWrap.innerHTML = `<span class="text-emerald-600 font-semibold"><span class="material-symbols-rounded ms-fill">check_circle</span> Acknowledged (${a.acknowledgmentCount})</span>`;
            } else {
                const ackBtn = document.createElement('button');
                ackBtn.type = 'button';
                ackBtn.className = 'btn btn-secondary text-[11px] px-2.5 py-1';
                ackBtn.textContent = a.acknowledgmentRequired ? 'Acknowledge Receipt' : 'Mark as Read';
                ackBtn.addEventListener('click', async () => {
                    await apiFetch(`/api/announcements/${a._id}/acknowledge`, { method: 'POST' });
                    notify('Announcement acknowledged.');
                    loadAnnouncements();
                });
                ackWrap.appendChild(ackBtn);
                if (isAdmin && a.acknowledgmentCount > 0) {
                    const cnt = document.createElement('span');
                    cnt.className = 'text-slate-400';
                    cnt.textContent = `${a.acknowledgmentCount} acknowledged`;
                    ackWrap.appendChild(cnt);
                }
            }
            footer.appendChild(ackWrap);

            if (isAdmin) {
                const adm = document.createElement('div');
                adm.className = 'flex items-center gap-3';
                const pinBtn = document.createElement('button');
                pinBtn.type = 'button';
                pinBtn.className = 'font-semibold text-slate-600 hover:text-primary';
                pinBtn.textContent = a.pinned ? 'Unpin' : 'Pin';
                pinBtn.addEventListener('click', async () => {
                    await apiFetch(`/api/announcements/${a._id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ pinned: !a.pinned })
                    });
                    loadAnnouncements();
                });
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'font-semibold text-red-600 hover:underline';
                delBtn.textContent = 'Delete';
                delBtn.addEventListener('click', async () => {
                    if (!confirm('Delete this announcement?')) return;
                    await apiFetch(`/api/announcements/${a._id}`, { method: 'DELETE' });
                    notify('Announcement deleted.');
                    loadAnnouncements();
                });
                adm.append(pinBtn, delBtn);
                footer.appendChild(adm);
            }

            card.append(top, content, footer);
            list.appendChild(card);
        }
    } catch (err) {
        list.innerHTML = `<p class="text-xs text-red-600 p-4">${err.message}</p>`;
    }
}
