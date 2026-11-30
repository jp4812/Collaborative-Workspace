// Nexus Corporate Directory Engine
const token = localStorage.getItem('token');
const user = JSON.parse(localStorage.getItem('user') || '{}');

// Auth Guard
if (!token) {
    window.location.href = '/signin.html';
}

// User Profile Setup
document.getElementById('userName').textContent = user.name || user.email || 'User';
const roleBadge = document.getElementById('userRoleBadge');
roleBadge.textContent = user.role || 'Member';
const isAdmin = user.role === 'Admin';

if (isAdmin) {
    roleBadge.className = 'badge badge-purple';
    document.getElementById('adminActionWrapper')?.classList.remove('hidden');
} else {
    roleBadge.className = 'badge badge-emerald';
}

// Logout
document.getElementById('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/signin.html';
});

// State
let allUsers = [];
let allWorkspaces = [];
let membershipsAvailable = true;
let directoryReady = false;

document.addEventListener('DOMContentLoaded', async () => {
    try {
        await fetchWorkspaces();
        await fetchUsers();
    } finally {
        if (typeof hideLoader === 'function') hideLoader();
    }

    // Event listeners
    document.getElementById('memberSearchInput').addEventListener('input', applyFilters);
    document.getElementById('roleFilterSelect').addEventListener('change', applyFilters);

    if (isAdmin) {
        setupProvisionModal();
    }
});

// 1. Fetch Workspaces to map memberships
async function fetchWorkspaces() {
    try {
        const res = await fetch('/api/workspaces', {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        if (!res.ok) throw new Error('Workspaces unavailable');
        const data = await res.json();
        allWorkspaces = Array.isArray(data) ? data : (data.workspaces || []);
    } catch (err) {
        membershipsAvailable = false;
        console.error('Failed to load workspaces:', err);
    }
}

// 2. Fetch Users
async function fetchUsers() {
    try {
        const res = await fetch('/api/auth/users', {
            headers: { 'Authorization': 'Bearer ' + token }
        });
        if (res.status === 401) {
            location.replace('/signin.html');
            return;
        }
        if (!res.ok) throw new Error('Directory unavailable');
        const data = await res.json();
        allUsers = Array.isArray(data) ? data : (data.users || []);

        directoryReady = true;
        updateStats();
        applyFilters();
    } catch (err) {
        directoryReady = false;
        console.error('Failed to fetch corporate directory:', err);
        const directory = document.getElementById('directoryGrid');
        directory.innerHTML = '<div class="nx-empty"><p role="alert">The team directory couldn’t load.</p><button type="button" class="btn btn-secondary">Retry</button></div>';
        directory.querySelector('button').addEventListener('click', fetchUsers);
        for (const id of ['statTotalUsers', 'statAdmins', 'statEmployees']) document.getElementById(id).textContent = '—';
    }
}

// 3. Update Stat Cards
function updateStats() {
    const total = allUsers.length;
    const admins = allUsers.filter(u => u.role === 'Admin').length;
    const employees = allUsers.filter(u => u.role === 'Member').length;

    document.getElementById('statTotalUsers').textContent = total;
    document.getElementById('statAdmins').textContent = admins;
    document.getElementById('statEmployees').textContent = employees;
}

// 4. Filter and Render Cards
function applyFilters() {
    if (!directoryReady) return;
    const query = document.getElementById('memberSearchInput').value.trim().toLowerCase();
    const roleFilter = document.getElementById('roleFilterSelect').value;

    const filtered = allUsers.filter(u => {
        const matchesQuery = (u.name && u.name.toLowerCase().includes(query)) ||
            (u.email && u.email.toLowerCase().includes(query));
        const matchesRole = roleFilter === 'ALL' || u.role === roleFilter;

        return matchesQuery && matchesRole;
    });

    renderDirectoryGrid(filtered);
}

function renderDirectoryGrid(users) {
    const directory = document.getElementById('directoryGrid');
    directory.replaceChildren();
    if (!users.length) {
        const empty = document.createElement('div');
        empty.className = 'nx-empty';
        empty.textContent = allUsers.length ? 'No team members match those filters.' : 'No team members to show.';
        directory.append(empty);
        return;
    }
    const table = document.createElement('table');
    table.className = 'nx-table';
    table.innerHTML = '<thead><tr><th scope="col">Team member</th><th scope="col">Role</th><th scope="col">Accessible workspaces</th><th scope="col">Provisioned</th></tr></thead>';
    const rows = table.createTBody();
    const formatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    for (const person of users) {
        const row = rows.insertRow();
        const name = person.name || person.email || 'Unnamed user';
        const identity = document.createElement('div');
        identity.className = 'nx-assignee';
        const avatar = document.createElement('span');
        avatar.className = 'nx-account-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = name.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase();
        const labels = document.createElement('span');
        const displayName = document.createElement('strong');
        displayName.className = 'nx-name';
        displayName.textContent = name;
        const email = document.createElement('span');
        email.className = 'nx-email';
        email.textContent = person.email || '';
        labels.append(displayName, email);
        identity.append(avatar, labels);
        row.insertCell().append(identity);

        const badge = document.createElement('span');
        badge.className = `badge ${person.role === 'Admin' ? 'badge-purple' : 'badge-emerald'}`;
        badge.textContent = person.role === 'Admin' ? 'Admin' : 'Member';
        row.insertCell().append(badge);

        const memberships = allWorkspaces.filter(ws => {
            const memberIds = [ws.owner, ...(ws.members || [])].filter(Boolean).map(member => member._id || member);
            return memberIds.includes(person._id);
        });
        row.insertCell().textContent = membershipsAvailable ? memberships.map(ws => ws.name).join(', ') || '—' : 'Unavailable';
        row.insertCell().textContent = person.createdAt ? formatter.format(new Date(person.createdAt)) : '—';
    }
    directory.append(table);
}

// 6. Setup Modal Provisioning (Admin Only)
function setupProvisionModal() {
    const modal = document.getElementById('provisionModal');
    const openBtn = document.getElementById('openProvisionModalBtn');
    const closeBtn = document.getElementById('closeProvisionModalBtn');
    const form = document.getElementById('modalProvisionForm');
    const roleSelect = document.getElementById('modalEmpRole');
    const emailInput = document.getElementById('modalEmpEmail');
    const domainHint = document.getElementById('domainHint');
    const msg = document.getElementById('modalMsg');

    openBtn?.addEventListener('click', () => {
        msg.classList.add('hidden');
        form.reset();
        roleSelect.dispatchEvent(new Event('change'));
        showAppDialog(modal, '#modalEmpName');
    });

    closeBtn?.addEventListener('click', () => {
        closeAppDialog(modal);
    });

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeAppDialog(modal);
    });

    roleSelect.addEventListener('change', () => {
        if (roleSelect.value === 'Admin') {
            emailInput.placeholder = 'admin@admin.nexus.in';
            domainHint.textContent = 'Must end with @admin.nexus.in';
        } else {
            emailInput.placeholder = 'employee@emp.nexus.in';
            domainHint.textContent = 'Must end with @emp.nexus.in';
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const name = document.getElementById('modalEmpName').value.trim();
        const role = roleSelect.value;
        const email = emailInput.value.trim();
        const password = document.getElementById('modalEmpPassword').value;

        msg.className = 'text-xs text-center font-medium text-gray-500';
        msg.textContent = 'Provisioning account...';
        msg.classList.remove('hidden');

        try {
            const res = await fetch('/api/auth/provision', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({ name, email, password, role })
            });

            const data = await res.json();

            if (res.ok) {
                msg.className = 'text-xs text-center font-medium text-emerald-600';
                msg.textContent = 'Account provisioned successfully!';
                form.reset();
                await fetchUsers();

                setTimeout(() => {
                    closeAppDialog(modal);
                    msg.classList.add('hidden');
                }, 1500);
            } else {
                msg.className = 'text-xs text-center font-medium text-red-600';
                msg.textContent = data.message || 'Provisioning failed.';
            }
        } catch (err) {
            console.error('Provisioning error:', err);
            msg.className = 'text-xs text-center font-medium text-red-600';
            msg.textContent = 'Network or server error.';
        }
    });
}
