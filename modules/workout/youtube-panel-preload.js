"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mmWorkoutYouTube", {
	open: (request, bounds) => ipcRenderer.send("workout-youtube:open", request, bounds),
	resize: (bounds) => ipcRenderer.send("workout-youtube:resize", bounds),
	control: (action) => ipcRenderer.send("workout-youtube:control", action),
	close: () => ipcRenderer.send("workout-youtube:close"),
	onClose: (callback) => {
		ipcRenderer.on("workout-youtube:closed", () => callback());
	}
});
