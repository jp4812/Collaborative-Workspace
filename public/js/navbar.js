let openDialog;
let dialogTrigger;

(function setupAppShell() {
    const sidebar = document.getElementById('appSidebar');
    const main = document.querySelector('.nx-main');
    const mobileButton = document.getElementById('mobileMenuBtn');
    const collapseButton = document.getElementById('collapseSidebar');
    const scrim = document.getElementById('sidebarScrim');
    const compact = matchMedia('(max-width: 900px)');
    window.lucide?.createIcons();
    let profile = {};
    try {
        profile = JSON.parse(localStorage.getItem('user') || '{}');
    } catch {
        // Authenticated pages retain their own session guard.
    }
    document.getElementById('navAnalyticsLink')?.classList.toggle('hidden', profile.role !== 'Admin');
    const name = profile.name || profile.email || 'User';
    document.getElementById('userInitials').textContent = name.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toUpperCase();
    const organization = document.getElementById('sidebarOrganization');
    if (profile.organization?.name) {
        organization.textContent = profile.organization.name;
        organization.title = profile.organization.name;
        organization.hidden = false;
    }

    function setCollapsed(collapsed) {
        document.body.classList.toggle('nx-collapsed', collapsed);
        collapseButton.setAttribute('aria-expanded', String(!collapsed));
        collapseButton.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
        collapseButton.title = collapseButton.getAttribute('aria-label');
    }
    setCollapsed(localStorage.getItem('nexus.sidebarCollapsed') === 'true');
    collapseButton.addEventListener('click', () => {
        const collapsed = !document.body.classList.contains('nx-collapsed');
        setCollapsed(collapsed);
        localStorage.setItem('nexus.sidebarCollapsed', String(collapsed));
    });

    function setMobileOpen(open, restoreFocus = false) {
        sidebar.classList.toggle('nx-sidebar-open', open);
        sidebar.inert = Boolean(openDialog) || (compact.matches && !open);
        main.inert = Boolean(openDialog) || (compact.matches && open);
        scrim.hidden = !open;
        mobileButton.setAttribute('aria-expanded', String(open));
        mobileButton.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
        if (open) sidebar.querySelector('a').focus();
        else if (restoreFocus) mobileButton.focus();
    }
    setMobileOpen(false);
    mobileButton.addEventListener('click', () => setMobileOpen(scrim.hidden));
    scrim.addEventListener('click', () => setMobileOpen(false, true));
    compact.addEventListener('change', () => setMobileOpen(false));
    sidebar.addEventListener('click', event => {
        if (compact.matches && event.target.closest('[data-sidebar-close]')) {
            setMobileOpen(false);
            document.getElementById('currentWorkspaceTitle')?.focus();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !scrim.hidden) setMobileOpen(false, true);
    });

    const profileBtn = document.getElementById('sidebarProfileBtn');
    profileBtn?.addEventListener('click', () => {
        const uid = profile.id || profile._id;
        if (typeof window.openProfileDrawer === 'function' && uid) {
            if (compact.matches && !scrim.hidden) setMobileOpen(false);
            window.openProfileDrawer(uid, false);
        } else {
            window.location.href = '/members.html?profile=me';
        }
    });
})();

function showAppDialog(dialog, focusSelector, trigger = document.activeElement) {
    dialogTrigger = trigger;
    openDialog = dialog;
    dialog.classList.remove('hidden');
    document.querySelectorAll('.nx-main, #appSidebar, .nx-mobile-top').forEach(area => {
        if (!area.contains(dialog)) area.inert = true;
    });
    (dialog.querySelector(focusSelector) || dialog.querySelector('button'))?.focus();
}

function closeAppDialog(dialog) {
    if (dialog !== openDialog) return;
    dialog.classList.add('hidden');
    document.querySelectorAll('.nx-main, #appSidebar, .nx-mobile-top').forEach(area => {
        area.inert = area.id === 'appSidebar' && matchMedia('(max-width: 900px)').matches &&
            !area.classList.contains('nx-sidebar-open');
    });
    openDialog = null;
    if (dialogTrigger?.isConnected) dialogTrigger.focus();
    dialogTrigger = null;
}

document.addEventListener('keydown', event => {
    if (!openDialog) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeAppDialog(openDialog);
    }
    if (event.key !== 'Tab') return;
    const focusable = [...openDialog.querySelectorAll('button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]')].filter(element => element.getClientRects().length);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
    }
});

function hideLoader() {
    const loader = document.getElementById('nxLoader');
    if (!loader) return;
    loader.classList.add('nx-hide');
    setTimeout(() => loader.remove(), 300);
}
setTimeout(hideLoader, 8000);
