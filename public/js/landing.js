'use strict';

document.documentElement.classList.add('js');

const header = document.querySelector('.site-header');
const nav = document.querySelector('#site-nav');
const menu = document.querySelector('.menu-toggle');
const mobile = matchMedia('(max-width: 760px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const sectionLinks = [...nav.querySelectorAll('a[href^="#"]')];
const sections = sectionLinks.map(link => document.querySelector(link.hash));
const main = document.querySelector('main');

const heroWords = [...document.querySelectorAll('.hero-rotator > span')];
let heroWordIndex = 0;
let heroRotation;

function updateHeroRotation() {
    clearInterval(heroRotation);
    if (reducedMotion.matches) {
        heroWords.forEach((word, index) => {
            word.classList.remove('is-leaving');
            word.classList.toggle('is-current', index === 0);
        });
        heroWordIndex = 0;
        return;
    }

    heroRotation = setInterval(() => {
        const previous = heroWords[heroWordIndex];
        heroWordIndex = (heroWordIndex + 1) % heroWords.length;
        previous.classList.replace('is-current', 'is-leaving');
        heroWords[heroWordIndex].classList.add('is-current');
    }, 3000);
}

document.querySelector('.hero-rotator').addEventListener('transitionend', event => {
    if (event.propertyName === 'transform') event.target.classList.remove('is-leaving');
});
reducedMotion.addEventListener('change', updateHeroRotation);
updateHeroRotation();

function setMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('menu-open', open);
}

menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') === 'false'));
mobile.addEventListener('change', () => setMenu(false));
nav.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || !mobile.matches) return;
    setMenu(false);
    if (link.hash) {
        const target = document.querySelector(link.hash);
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
    }
});
header.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.getAttribute('aria-expanded') !== 'true') return;
    setMenu(false);
    menu.focus();
});

let scrollFrame;
function updateNavigation() {
    scrollFrame = undefined;
    header.classList.toggle('scrolled', window.scrollY > 12);
    const threshold = header.offsetHeight + 66;
    const active = sections.findIndex(section => {
        const bounds = section.getBoundingClientRect();
        return bounds.top <= threshold && bounds.bottom > threshold;
    });
    sectionLinks.forEach((link, index) => {
        if (index === active) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
    });
}
function queueNavigationUpdate() {
    if (scrollFrame === undefined) scrollFrame = requestAnimationFrame(updateNavigation);
}

window.addEventListener('scroll', queueNavigationUpdate, { passive: true });
window.addEventListener('resize', queueNavigationUpdate);
updateNavigation();

document.querySelectorAll('[data-tabs]').forEach(tabList => {
    const tabs = [...tabList.querySelectorAll('button')];
    const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));

    function selectTab(selected) {
        tabs.forEach((tab, index) => {
            const isSelected = index === selected;
            tab.setAttribute('aria-selected', String(isSelected));
            tab.tabIndex = isSelected ? 0 : -1;
            panels[index].hidden = !isSelected;
        });
    }

    tabList.setAttribute('role', 'tablist');
    tabs.forEach((tab, index) => {
        tab.setAttribute('role', 'tab');
        panels[index].setAttribute('role', 'tabpanel');
        panels[index].setAttribute('aria-labelledby', tab.id);
        panels[index].tabIndex = 0;
        tab.addEventListener('click', () => selectTab(index));
        tab.addEventListener('keydown', event => {
            const targets = {
                ArrowLeft: (index - 1 + tabs.length) % tabs.length,
                ArrowRight: (index + 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1
            };
            if (!Object.hasOwn(targets, event.key)) return;
            event.preventDefault();
            const target = targets[event.key];
            selectTab(target);
            tabs[target].focus();
        });
    });
    selectTab(0);
    tabList.hidden = false;
});

const task = document.querySelector('#demo-task');
const moveButton = document.querySelector('#move-task');
const announcement = document.querySelector('#demo-status');
const lanes = [...document.querySelectorAll('[data-demo-board] .lane')];
const statuses = lanes.map(lane => lane.querySelector('h4').textContent);
let currentLane = 0;
let movement;

function moveCard(card, destination) {
    const before = card.getBoundingClientRect();
    destination.append(card);
    if (reducedMotion.matches || !card.animate) return;
    const after = card.getBoundingClientRect();
    return card.animate([
        { transform: `translate(${before.left - after.left}px, ${before.top - after.top}px)`, zIndex: 1 },
        { transform: 'none', zIndex: 1 }
    ], { duration: 380, easing: 'ease-out' });
}

moveButton.addEventListener('click', () => {
    movement?.cancel();
    currentLane = (currentLane + 1) % lanes.length;
    movement = moveCard(task, lanes[currentLane]);
    announcement.textContent = `Check page links moved to ${statuses[currentLane]}.`;
    moveButton.textContent = currentLane === lanes.length - 1
        ? 'Reset to To Do'
        : `Move to ${statuses[currentLane + 1]}`;
});
moveButton.parentElement.hidden = false;

if ('IntersectionObserver' in window && !reducedMotion.matches) {
    const observer = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('revealed');
            observer.unobserve(entry.target);
        });
    }, { rootMargin: '0px 0px -75px 0px' });
    main.querySelectorAll('.reveal').forEach(section => observer.observe(section));
}

const heroBoard = document.querySelector('[data-hero-board]');
const heroStage = heroBoard.closest('.hero-stage');
const heroIllustration = matchMedia('(min-width: 901px)');

if ('IntersectionObserver' in window) {
    const heroObserver = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || !heroIllustration.matches || reducedMotion.matches) return;
        heroObserver.disconnect();
        heroStage.classList.add('hero-in-view');
        setTimeout(() => {
            const bounds = heroBoard.getBoundingClientRect();
            if (!heroIllustration.matches || reducedMotion.matches || bounds.top >= innerHeight || bounds.bottom <= header.offsetHeight) return;

            const [toDo, inProgress] = heroBoard.querySelectorAll('.lane');
            moveCard(document.querySelector('#hero-task'), inProgress);
            toDo.querySelector('h3 span').textContent = '1';
            inProgress.querySelector('h3 span').textContent = '2';
        }, 1350);
    }, { threshold: .4 });
    heroObserver.observe(heroBoard);
}
