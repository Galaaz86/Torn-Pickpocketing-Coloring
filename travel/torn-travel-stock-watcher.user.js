// ==UserScript==
// @name         Torn Travel Stock Restock Watcher
// @namespace    https://www.torn.com/
// @version      1.0.7
// @description  Watch travel-shop items and flash, sound, and notify when stock returns
// @author       Galaaz86 [4178341]
// @license      MIT License
// @match        https://www.torn.com/page.php?sid=travel*
// @grant        none
// @run-at       document-idle
// @downloadURL https://update.greasyfork.org/scripts/602011/Torn%20Travel%20Stock%20Restock%20Watcher.user.js
// @updateURL https://update.greasyfork.org/scripts/602011/Torn%20Travel%20Stock%20Restock%20Watcher.meta.js
// ==/UserScript==

(function () {
	'use strict';

	if (window.__TORN_TRAVEL_STOCK_WATCHER_RUNNING__) return;
	window.__TORN_TRAVEL_STOCK_WATCHER_RUNNING__ = true;

	const STORAGE_KEY = 'TORN_TRAVEL_STOCK_WATCHER_ITEMS';
	const ALERT_SOUND_DURATION = 1.8;
	const stockByItem = new Map();
	const alertingItems = new Set();
	const activeNotifications = new Set();
	const watchedItems = loadWatchedItems();
	let audioContext = null;
	let alertSoundBufferPromise = null;
	let alertSoundSource = null;
	let alertSoundStarting = false;
	let alertSoundRequested = false;

	function prepareAudio() {
		if (!window.AudioContext) {
			console.error('[Travel Stock Watcher] Web Audio is not supported; alert sound is unavailable.');
			return;
		}
		try {
			if (!audioContext) audioContext = new AudioContext();
			const resume = audioContext.state === 'suspended'
				? audioContext.resume()
				: Promise.resolve();
			resume.then(() => {
				if (alertSoundRequested && audioContext.state === 'running') playAlertSound();
			}).catch(error => {
				console.error('[Travel Stock Watcher] Could not enable alert sound.', error);
			});
		} catch (error) {
			console.error('[Travel Stock Watcher] Could not initialize alert sound.', error);
		}
	}

	function loadWatchedItems() {
		try {
			const stored = localStorage.getItem(STORAGE_KEY);
			const items = stored ? JSON.parse(stored) : [];
			if (!Array.isArray(items) || !items.every(item => typeof item === 'string')) {
				throw new TypeError('Stored watched items must be an array of strings.');
			}
			return new Set(items);
		} catch (error) {
			console.error('[Travel Stock Watcher] Could not load watched items.', error);
			return new Set();
		}
	}

	function saveWatchedItems() {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify([...watchedItems]));
		} catch (error) {
			console.error('[Travel Stock Watcher] Could not save watched items.', error);
		}
	}

	async function requestNotificationPermission() {
		if (!window.Notification) {
			console.warn('[Travel Stock Watcher] Desktop notifications are not supported by this browser.');
			return;
		}
		if (Notification.permission === 'default') {
			try {
				const permission = await Notification.requestPermission();
				if (permission !== 'granted') {
					console.warn('[Travel Stock Watcher] Desktop notifications were not enabled.');
				}
			} catch (error) {
				console.error('[Travel Stock Watcher] Could not request notification permission.', error);
			}
		} else if (Notification.permission === 'denied') {
			console.warn('[Travel Stock Watcher] Desktop notifications are blocked; allow them in browser site settings.');
		}
	}

	function showRestockNotification(itemName, stock) {
		if (!window.Notification || Notification.permission !== 'granted') return;

		try {
			const notification = new Notification('Torn travel stock restocked', {
				body: `${itemName} is back in stock (${stock}).`,
				tag: `torn-travel-stock-${itemName}`,
				requireInteraction: true,
			});
			activeNotifications.add(notification);
			notification.onclose = () => activeNotifications.delete(notification);
			notification.onclick = () => {
				window.focus();
				stopAlert();
			};
		} catch (error) {
			console.error('[Travel Stock Watcher] Could not show restock notification.', error);
		}
	}

	function addStyles() {
		const style = document.createElement('style');
		style.textContent = `
			.torn-stock-watch-control {
				display: inline-flex;
				align-items: center;
				gap: 3px;
				margin-left: 8px;
				font-size: 11px;
				white-space: nowrap;
				cursor: pointer;
			}
			.torn-stock-watch-flash {
				position: fixed;
				inset: 0;
				z-index: 2147483647;
				background: rgba(255, 0, 0, .55);
				opacity: 0;
				pointer-events: none !important;
				animation: torn-stock-watch-pulse 1.2s ease-in-out infinite;
			}
			@keyframes torn-stock-watch-pulse {
				0%, 100% { opacity: 0; }
				10%, 30% { opacity: 1; }
				20%, 40% { opacity: 0; }
			}
		`;
		document.head.appendChild(style);
	}

	function getItemKey(row, name) {
		const form = row.querySelector('form[id^="item-"][id$="-form"]');
		return form ? form.id.slice(0, -5) : name.trim().toLowerCase();
	}

	function readStock(stockCell) {
		const match = stockCell.textContent.trim().match(/([\d,]+)\s*$/);
		return match ? Number(match[1].replace(/,/g, '')) : null;
	}

	function ensureWatchControl(nameCell, itemKey, itemName) {
		let control = nameCell.querySelector('.torn-stock-watch-control');
		if (control) return;

		control = document.createElement('label');
		control.className = 'torn-stock-watch-control';
		control.title = `Watch ${itemName} stock`;

		const checkbox = document.createElement('input');
		checkbox.type = 'checkbox';
		checkbox.checked = watchedItems.has(itemKey);
		checkbox.setAttribute('aria-label', `Watch ${itemName} stock`);
		checkbox.addEventListener('change', () => {
			prepareAudio();
			if (checkbox.checked) {
				watchedItems.add(itemKey);
				requestNotificationPermission();
			} else {
				watchedItems.delete(itemKey);
			}
			saveWatchedItems();
		});

		const labelText = document.createElement('span');
		labelText.textContent = 'Watch';
		control.append(checkbox, labelText);
		nameCell.appendChild(control);
	}

	function playBeep(context, startTime) {
		const oscillator = context.createOscillator();
		const filter = context.createBiquadFilter();
		const gain = context.createGain();
		const duration = 0.28;

		oscillator.type = 'sawtooth';
		oscillator.frequency.setValueAtTime(480, startTime);
		oscillator.frequency.exponentialRampToValueAtTime(170, startTime + duration);
		filter.type = 'bandpass';
		filter.frequency.setValueAtTime(1100, startTime);
		filter.frequency.exponentialRampToValueAtTime(600, startTime + duration);
		filter.Q.setValueAtTime(1.4, startTime);
		gain.gain.setValueAtTime(0.0001, startTime);
		gain.gain.exponentialRampToValueAtTime(0.5, startTime + 0.015);
		gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
		oscillator.connect(filter);
		filter.connect(gain);
		gain.connect(context.destination);
		oscillator.start(startTime);
		oscillator.stop(startTime + duration);
	}

	function getAlertSoundBuffer() {
		if (!alertSoundBufferPromise) {
			const OfflineAudioContext = window.OfflineAudioContext;
			if (!OfflineAudioContext) {
				throw new Error('OfflineAudioContext is not supported.');
			}

			const sampleRate = audioContext.sampleRate;
			const offlineContext = new OfflineAudioContext(
				1,
				Math.ceil(sampleRate * ALERT_SOUND_DURATION),
				sampleRate,
			);
			for (let beep = 0; beep < 5; beep++) {
				playBeep(offlineContext, beep * 0.35);
			}
			alertSoundBufferPromise = offlineContext.startRendering();
		}
		return alertSoundBufferPromise;
	}

	async function playAlertSound() {
		if (!audioContext || alertSoundSource || alertSoundStarting) return;
		alertSoundStarting = true;

		try {
			if (audioContext.state === 'suspended') await audioContext.resume();
			if (audioContext.state !== 'running') {
				throw new Error(`Audio context is ${audioContext.state}.`);
			}

			const buffer = await getAlertSoundBuffer();
			if (!alertSoundRequested || alertSoundSource) return;

			alertSoundSource = audioContext.createBufferSource();
			alertSoundSource.buffer = buffer;
			alertSoundSource.loop = true;
			alertSoundSource.connect(audioContext.destination);
			alertSoundSource.start();
		} catch (error) {
			console.error('[Travel Stock Watcher] Could not play alert sound.', error);
		} finally {
			alertSoundStarting = false;
		}
	}

	function startAlertSound() {
		if (alertSoundRequested) return;
		alertSoundRequested = true;
		playAlertSound();
	}

	function flashPage() {
		if (document.querySelector('.torn-stock-watch-flash')) return;
		const flash = document.createElement('div');
		flash.className = 'torn-stock-watch-flash';
		document.body.appendChild(flash);
	}

	function stopAlert() {
		alertingItems.clear();
		alertSoundRequested = false;
		if (alertSoundSource) {
			alertSoundSource.stop();
			alertSoundSource.disconnect();
			alertSoundSource = null;
		}
		activeNotifications.forEach(notification => notification.close());
		activeNotifications.clear();
		document.querySelector('.torn-stock-watch-flash')?.remove();
	}

	function scanRows() {
		document.querySelectorAll('[data-tt-content-type="stock"]').forEach(stockCell => {
			const row = stockCell.closest('li');
			const nameCell = row?.querySelector('[data-tt-content-type="name"]');
			const nameButton = nameCell?.querySelector('button');
			if (!row || !nameCell || !nameButton) return;

			const itemName = nameButton.textContent.trim();
			const itemKey = getItemKey(row, itemName);
			const stock = readStock(stockCell);
			if (!itemName || stock === null) return;

			ensureWatchControl(nameCell, itemKey, itemName);

			const previousStock = stockByItem.get(itemKey);
			if (previousStock === 0 && stock > 0 && watchedItems.has(itemKey)) {
				alertingItems.add(itemKey);
				flashPage();
				startAlertSound();
				showRestockNotification(itemName, stock);
			}
			if (stock === 0 && alertingItems.delete(itemKey) && alertingItems.size === 0) {
				document.querySelector('.torn-stock-watch-flash')?.remove();
			}
			stockByItem.set(itemKey, stock);
		});
	}

	addStyles();
	prepareAudio();
	document.addEventListener('pointerdown', prepareAudio, true);
	document.addEventListener('keydown', prepareAudio, true);
	document.addEventListener('click', stopAlert, true);
	scanRows();
	new MutationObserver(scanRows).observe(document.body, {
		childList: true,
		subtree: true,
		characterData: true,
	});
})();
