const moment = require("moment-timezone");
const WeatherUtils = require("../../defaultmodules/weather/weatherutils.js");
const { normalizeSpeech, spokenNumber } = require("./command-matcher.js");

function weatherAnswer (weather, action, tomorrow = false, now = Date.now()) {
	const current = action === "WEATHER_NOW" && !tomorrow;
	const source = current ? weather?.current : weather?.forecast;
	const noun = current ? "Current weather" : "The forecast";
	if (!source || (current ? !source.current : !source.forecast?.length)) return `${noun} is unavailable.`;
	const maxAge = Math.max(30 * 60_000, 3 * (source.updateInterval ?? 0));
	if (now - source.receivedAt > maxAge || (current && source.current.date && now - source.current.date > maxAge)) {
		return `${noun} is out of date.`;
	}
	const zone = source.forecast?.[0]?.timeZone;
	const localDay = (date) => zone && moment.tz.zone(zone) ? moment.tz(date, zone) : moment(date);
	const day = localDay(now).add(tomorrow ? 1 : 0, "day").format("YYYY-MM-DD");
	const entry = current ? source.current : source.forecast.find(({ date }) => date && localDay(date).format("YYYY-MM-DD") === day);
	if (!entry) return `The forecast for ${tomorrow ? "tomorrow" : "today"} is unavailable.`;

	const temperature = (value) => {
		if (!Number.isFinite(value)) return null;
		const degrees = Math.round(WeatherUtils.convertTemp(value, source.tempUnits));
		return `${degrees} degrees ${source.tempUnits === "imperial" ? "Fahrenheit" : "Celsius"}`;
	};
	const condition = entry.weatherType?.replace(/[-_]/g, " ").replace(/^(?:night|day)\s+|\s+(?:night|day)$/g, "");
	if (current) {
		const details = [condition, temperature(entry.temperature)].filter(Boolean);
		return details.length ? `Right now it’s ${details.join(" and ")}.` : "Current weather is unavailable.";
	}

	const period = tomorrow ? "tomorrow" : "today";
	if (action === "WEATHER_RAIN") {
		if (entry.rain > 0 || entry.showers > 0 || /rain|drizzle|showers/.test(condition ?? "")) return `Rain is forecast ${period}.`;
		if (entry.rain === 0 || entry.precipitationAmount === 0) return `No rain is forecast ${period}.`;
		return `The rain forecast for ${period} is unavailable.`;
	}
	const high = temperature(entry.maxTemperature);
	if (action === "WEATHER_HIGH") return high ? `The high ${period} is ${high}.` : `The high for ${period} is unavailable.`;
	const details = [condition, high && `a high of ${high}`].filter(Boolean);
	return details.length ? `Expect ${details.join(" and ")} ${period}.` : `The forecast for ${period} is unavailable.`;
}

function timerDuration (text) {
	const match = normalizeSpeech(text).match(/^(.+?) (seconds?|minutes?|hours?)(?: (?:rest )?timer)?$/);
	if (!match) return 0;
	const amount = spokenNumber(match[1]);
	const unit = { s: 1, m: 60, h: 3600 }[match[2][0]];
	return amount * unit;
}

function durationLabel (seconds) {
	const minutes = Math.floor(seconds / 60);
	const remainder = seconds % 60;
	const labels = [];
	if (minutes) labels.push(`${minutes} minute${minutes === 1 ? "" : "s"}`);
	if (remainder || !minutes) labels.push(`${remainder} second${remainder === 1 ? "" : "s"}`);
	return labels.join(" and ");
}

module.exports = { durationLabel, timerDuration, weatherAnswer };
