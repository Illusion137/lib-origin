import type { Alerts, AlertsImpactFeedback, AlertsNotificationFeedback } from '@native/alerts/alerts.base';

const notification_patterns: Record<AlertsNotificationFeedback, number[]> = {
	SUCCESS: [10, 50, 10],
	WARNING: [20, 60, 20],
	ERROR: [30, 40, 30, 40, 30]
};

const impact_durations: Record<AlertsImpactFeedback, number> = {
	LIGHT: 10,
	MEDIUM: 20,
	HEAVY: 30,
	RIGID: 15,
	SOFT: 8
};

function vibrate(pattern: number | number[]): undefined {
	navigator.vibrate?.(pattern);
	return undefined;
}

export const web_alerts: Alerts = {
	haptic_notification: async type => vibrate(notification_patterns[type]),
	haptic_impact: async style => vibrate(impact_durations[style]),
	haptic_selection: async () => vibrate(5),
	alert: (title, message, buttons) => {
		const text = message === undefined ? title : `${title}\n\n${message}`;
		if (buttons === undefined || buttons.length <= 1) {
			window.alert(text);
			buttons?.[0]?.on_press?.();
			return;
		}
		const cancel_button = buttons.find(button => button.style === 'cancel');
		const confirm_button = buttons.find(button => button.style !== 'cancel');
		if (window.confirm(text)) confirm_button?.on_press?.();
		else cancel_button?.on_press?.();
	}
};
