/* global CalendarPanelUtils */

Module.register("calendar-panel", {
	maximumNumberOfDays: 365,
	loaded: false,
	events: [],
	anchorDate: null,
	view: "month",
	selectedEvent: null,
	panel: null,
	escapeHandler: null,
	resizeHandler: null,

	start () {
		this.anchorDate = CalendarPanelUtils.startOfDay(new Date());
	},

	getStyles () {
		return ["calendar-panel.css"];
	},

	getScripts () {
		return ["calendar-utils.js"];
	},

	getDom () {
		const wrapper = document.createElement("div");
		wrapper.className = "calendar-panel-launcher";
		const button = document.createElement("button");
		button.className = "calendar-open-button";
		button.type = "button";
		button.textContent = "Open calendar";
		button.addEventListener("click", () => this.openPanel());
		wrapper.appendChild(button);
		return wrapper;
	},

	notificationReceived (notification, payload) {
		if (notification === "CALENDAR_EVENTS") {
			this.events = CalendarPanelUtils.normalizeEvents(payload);
			this.loaded = true;
			this.loadedRange = CalendarPanelUtils.loadedWindow(new Date(), this.maximumNumberOfDays);
			if (this.selectedEvent) {
				this.selectedEvent = this.events.find((event) => this.eventKey(event) === this.eventKey(this.selectedEvent)) || null;
			}
			if (this.panel?.isConnected) this.renderContent();
		} else if (notification === "OPEN_CALENDAR") {
			this.openPanel();
		} else if (notification === "CALENDAR_VIEW") {
			if (!["day", "week"].includes(payload?.view) || !/^\d{4}-\d{2}-\d{2}$/.test(payload.date)) return;
			const anchorDate = new Date(`${payload.date}T00:00:00`);
			if (CalendarPanelUtils.dayKey(anchorDate) === payload.date) this.setView(payload.view, anchorDate);
		} else if (notification === "CLOSE_CALENDAR" || notification === "WORKOUT_PANEL_OPEN") {
			this.closePanel();
		}
	},

	setView (view, anchorDate = this.anchorDate) {
		this.view = view;
		this.anchorDate = anchorDate;
		this.selectedEvent = null;
		if (this.panel?.isConnected) this.renderContent();
		else this.openPanel();
	},

	openPanel () {
		if (this.panel?.isConnected) return;
		if (this.panel) this.closePanel();

		this.sendNotification("CALENDAR_PANEL_OPEN");
		const panel = document.createElement("section");
		panel.id = "calendar-panel";
		panel.className = "calendar-panel";
		panel.setAttribute("role", "dialog");
		panel.setAttribute("aria-modal", "false");
		panel.setAttribute("aria-label", "Calendar");

		const topbar = document.createElement("div");
		topbar.className = "calendar-panel__topbar";
		const title = document.createElement("div");
		title.className = "calendar-panel__title";
		title.textContent = "Calendar";
		const closeButton = document.createElement("button");
		closeButton.className = "calendar-panel__close";
		closeButton.type = "button";
		closeButton.textContent = "Close";
		closeButton.addEventListener("click", () => this.closePanel());
		topbar.append(title, closeButton);

		const controls = document.createElement("div");
		controls.className = "calendar-panel__controls";
		const navigation = document.createElement("div");
		navigation.className = "calendar-panel__navigation";
		const previous = this.makeButton("Previous period", "‹", () => this.navigate(-1));
		const period = document.createElement("div");
		period.className = "calendar-panel__period";
		period.setAttribute("aria-live", "polite");
		const next = this.makeButton("Next period", "›", () => this.navigate(1));
		const today = this.makeButton("Go to today", "Today", () => {
			this.anchorDate = CalendarPanelUtils.startOfDay(new Date());
			this.selectedEvent = null;
			this.renderContent();
		});
		navigation.append(previous, period, next, today);

		const views = document.createElement("div");
		views.className = "calendar-panel__views";
		const viewButtons = {};
		for (const view of ["month", "week", "day", "agenda"]) {
			const button = this.makeButton(`Show ${view} view`, view[0].toUpperCase() + view.slice(1), () => this.setView(view));
			button.classList.add("calendar-panel__view");
			button.dataset.view = view;
			viewButtons[view] = button;
			views.appendChild(button);
		}
		controls.append(navigation, views);

		const content = document.createElement("div");
		content.className = "calendar-panel__content";

		panel.append(topbar, controls, content);
		document.body.appendChild(panel);
		this.panel = panel;
		this.panelContent = content;
		this.periodLabel = period;
		this.previousButton = previous;
		this.nextButton = next;
		this.viewButtons = viewButtons;

		this.escapeHandler = (event) => {
			if (event.key === "Escape") this.closePanel();
		};
		this.resizeHandler = () => this.renderContent();
		window.addEventListener("keydown", this.escapeHandler);
		window.addEventListener("resize", this.resizeHandler, { passive: true });
		this.renderContent();
		closeButton.focus();
	},

	makeButton (label, text, handler) {
		const button = document.createElement("button");
		button.className = "calendar-panel__button";
		button.type = "button";
		button.setAttribute("aria-label", label);
		button.textContent = text;
		button.addEventListener("click", handler);
		return button;
	},

	closePanel () {
		if (!this.panel) return;
		this.panel.remove();
		this.panel = null;
		this.sendNotification("CALENDAR_PANEL_CLOSED");
		this.panelContent = null;
		this.periodLabel = null;
		this.previousButton = null;
		this.nextButton = null;
		this.viewButtons = null;
		window.removeEventListener("keydown", this.escapeHandler);
		window.removeEventListener("resize", this.resizeHandler);
		this.escapeHandler = null;
		this.resizeHandler = null;
		this.selectedEvent = null;
	},

	navigate (direction) {
		this.anchorDate = CalendarPanelUtils.shiftViewDate(this.getEffectiveView(), this.anchorDate, direction);
		this.selectedEvent = null;
		this.renderContent();
	},

	getEffectiveView () {
		return window.innerWidth <= 700 && this.view === "month" ? "agenda" : this.view;
	},

	renderContent () {
		if (!this.panelContent) return;
		const effectiveView = this.getEffectiveView();
		const range = CalendarPanelUtils.viewRange(effectiveView, this.anchorDate);
		this.periodLabel.textContent = this.getPeriodLabel(effectiveView, range);
		this.previousButton.disabled = !CalendarPanelUtils.isInLoadedRange(
			this.getShiftedRange(effectiveView, -1), this.loadedRange
		);
		this.nextButton.disabled = !CalendarPanelUtils.isInLoadedRange(
			this.getShiftedRange(effectiveView, 1), this.loadedRange
		);
		for (const [view, button] of Object.entries(this.viewButtons)) {
			button.classList.toggle("is-active", effectiveView === view);
			button.setAttribute("aria-pressed", String(effectiveView === view));
		}
		this.panelContent.replaceChildren();

		if (!this.loaded) {
			this.panelContent.appendChild(this.statusMessage("Waiting for events from the existing calendar module…"));
			return;
		}
		if (!CalendarPanelUtils.isInLoadedRange(range, this.loadedRange)) {
			const message = this.statusMessage("This period is outside the one-year event window loaded by the existing calendar.");
			this.panelContent.appendChild(message);
			return;
		}
		if (["day", "week"].includes(effectiveView) && !this.events.some((event) => event.start < range.end.getTime() && event.end > range.start.getTime())) {
			this.panelContent.appendChild(this.statusMessage(`No events ${effectiveView === "day" ? "on this day" : "this week"}.`));
			return;
		}
		if (!this.events.length) {
			this.panelContent.appendChild(this.statusMessage("No events were returned by the existing calendar module."));
			return;
		}
		if (this.selectedEvent) {
			this.panelContent.appendChild(this.renderEventDetail(this.selectedEvent));
			return;
		}
		if (effectiveView === "month") {
			this.panelContent.appendChild(this.renderMonth());
		} else if (effectiveView === "week") {
			this.panelContent.appendChild(this.renderWeek(range));
		} else if (effectiveView === "day") {
			this.panelContent.appendChild(this.renderDay(range.start));
		} else {
			this.panelContent.appendChild(this.renderAgenda());
		}
	},

	getShiftedRange (view, direction) {
		return CalendarPanelUtils.viewRange(view, CalendarPanelUtils.shiftViewDate(view, this.anchorDate, direction));
	},

	getPeriodLabel (view, range) {
		const locale = config.locale || undefined;
		if (view === "month") {
			return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(this.anchorDate);
		}
		if (view === "day") {
			return new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(range.start);
		}
		const end = CalendarPanelUtils.addDays(range.end, -1);
		const options = { month: "short", day: "numeric" };
		const startLabel = new Intl.DateTimeFormat(locale, options).format(range.start);
		const endLabel = new Intl.DateTimeFormat(locale, { ...options, year: "numeric" }).format(end);
		return `${startLabel} – ${endLabel}`;
	},

	statusMessage (text) {
		const message = document.createElement("div");
		message.className = "calendar-panel__status";
		message.textContent = text;
		return message;
	},

	renderMonth () {
		const wrapper = document.createElement("div");
		wrapper.className = "calendar-panel__month";
		const weekdayRow = document.createElement("div");
		weekdayRow.className = "calendar-panel__weekday-row";
		const locale = config.locale || undefined;
		const weekdays = CalendarPanelUtils.daysInRange(new Date(2023, 0, 1), 7);
		for (const day of weekdays) {
			const label = document.createElement("div");
			label.textContent = new Intl.DateTimeFormat(locale, { weekday: "short" }).format(day);
			weekdayRow.appendChild(label);
		}
		const grid = document.createElement("div");
		grid.className = "calendar-panel__month-grid";
		const start = CalendarPanelUtils.monthGridStart(this.anchorDate);
		const todayKey = CalendarPanelUtils.dayKey(new Date());
		for (const day of CalendarPanelUtils.daysInRange(start, 42)) {
			const cell = document.createElement("section");
			cell.className = "calendar-panel__day-cell";
			if (day.getMonth() !== this.anchorDate.getMonth()) cell.classList.add("is-outside-month");
			if (CalendarPanelUtils.dayKey(day) === todayKey) cell.classList.add("is-today");
			const heading = document.createElement("div");
			heading.className = "calendar-panel__day-number";
			heading.textContent = String(day.getDate());
			cell.appendChild(heading);
			const list = document.createElement("div");
			list.className = "calendar-panel__event-list";
			for (const event of CalendarPanelUtils.eventsForDay(this.events, day)) {
				list.appendChild(this.eventButton(event, day, true));
			}
			cell.appendChild(list);
			grid.appendChild(cell);
		}
		wrapper.append(weekdayRow, grid);
		return wrapper;
	},

	renderWeek (range) {
		const wrapper = document.createElement("div");
		wrapper.className = "calendar-panel__week-grid";
		const todayKey = CalendarPanelUtils.dayKey(new Date());
		for (const day of CalendarPanelUtils.daysInRange(range.start, 7)) {
			const column = document.createElement("section");
			column.className = "calendar-panel__week-day";
			if (CalendarPanelUtils.dayKey(day) === todayKey) column.classList.add("is-today");
			const heading = document.createElement("h3");
			heading.className = "calendar-panel__week-heading";
			heading.textContent = new Intl.DateTimeFormat(config.locale || undefined, { weekday: "short", month: "short", day: "numeric" }).format(day);
			column.appendChild(heading);
			const list = document.createElement("div");
			list.className = "calendar-panel__event-list";
			for (const event of CalendarPanelUtils.eventsForDay(this.events, day)) {
				list.appendChild(this.eventButton(event, day, false));
			}
			column.appendChild(list);
			wrapper.appendChild(column);
		}
		return wrapper;
	},

	renderDay (day) {
		const list = document.createElement("div");
		list.className = "calendar-panel__agenda calendar-panel__agenda-list calendar-panel__day";
		for (const event of CalendarPanelUtils.eventsForDay(this.events, day)) {
			list.appendChild(this.eventButton(event, day, false));
		}
		return list;
	},

	renderAgenda () {
		const wrapper = document.createElement("div");
		wrapper.className = "calendar-panel__agenda";
		const start = CalendarPanelUtils.startOfDay(this.anchorDate);
		const todayKey = CalendarPanelUtils.dayKey(new Date());
		for (const day of CalendarPanelUtils.daysInRange(start, 14)) {
			const dayEvents = CalendarPanelUtils.eventsForDay(this.events, day);
			if (!dayEvents.length) continue;
			const section = document.createElement("section");
			section.className = "calendar-panel__agenda-day";
			if (CalendarPanelUtils.dayKey(day) === todayKey) section.classList.add("is-today");
			const heading = document.createElement("h3");
			heading.textContent = new Intl.DateTimeFormat(config.locale || undefined, { weekday: "long", month: "long", day: "numeric" }).format(day);
			section.appendChild(heading);
			const list = document.createElement("div");
			list.className = "calendar-panel__agenda-list";
			for (const event of dayEvents) list.appendChild(this.eventButton(event, day, false));
			section.appendChild(list);
			wrapper.appendChild(section);
		}
		if (this.events.length === 0) {
			return this.statusMessage("No events were returned by the existing calendar module.");
		}
		if (!wrapper.childElementCount) return this.statusMessage("No events in this period.");
		return wrapper;
	},

	eventButton (event, day, compact) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = compact ? "calendar-panel__event calendar-panel__event--compact" : "calendar-panel__event";
		button.setAttribute("aria-label", `${event.title}, ${CalendarPanelUtils.eventTimeForDay(event, day, config.locale || undefined)}`);
		const title = document.createElement("span");
		title.className = "calendar-panel__event-title";
		title.textContent = event.title;
		const time = document.createElement("span");
		time.className = "calendar-panel__event-time";
		time.textContent = CalendarPanelUtils.eventTimeForDay(event, day, config.locale || undefined);
		button.append(title, time);
		button.addEventListener("click", () => {
			this.selectedEvent = event;
			this.renderContent();
		});
		return button;
	},

	renderEventDetail (event) {
		const wrapper = document.createElement("article");
		wrapper.className = "calendar-panel__detail";
		const back = this.makeButton("Back to calendar", "‹ Calendar", () => {
			this.selectedEvent = null;
			this.renderContent();
		});
		back.classList.add("calendar-panel__back");
		const title = document.createElement("h2");
		title.textContent = event.title;
		const date = document.createElement("p");
		date.className = "calendar-panel__detail-date";
		date.textContent = CalendarPanelUtils.eventDetailDate(event, config.locale || undefined);
		wrapper.append(back, title, date);
		if (event.location) this.appendDetailField(wrapper, "Location", event.location);
		if (event.description) this.appendDetailField(wrapper, "Description", event.description);
		if (event.calendarName) this.appendDetailField(wrapper, "Calendar", event.calendarName);
		return wrapper;
	},

	appendDetailField (parent, labelText, value) {
		const field = document.createElement("section");
		field.className = "calendar-panel__detail-field";
		const label = document.createElement("h3");
		label.textContent = labelText;
		const text = document.createElement("p");
		text.textContent = value;
		field.append(label, text);
		parent.appendChild(field);
	},

	eventKey (event) {
		return `${event.title}\u0000${event.start}\u0000${event.end}`;
	}
});
