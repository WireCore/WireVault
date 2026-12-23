// Texts from the mobile boards (.superpowers/sdd/design/M-*.dc.html), verbatim.
export const de = {
	'nav.label': 'Hauptnavigation',
	'nav.vault': 'Tresor',
	'nav.codes': 'Codes',
	'nav.generator': 'Generator',
	'nav.security': 'Sicherheit',
	'nav.more': 'Mehr',
	'connect.tagline': 'Verschlüsselt, bevor es\ndein Gerät verlässt.',
	'connect.title': 'Mit deinem Server verbinden',
	'connect.text':
		'Du meldest dich im Browser an und bestätigst dort diese App.',
	'connect.server': 'Server-Adresse',
	'connect.browser': 'Im Browser verbinden',
	'connect.qr': 'QR-Code aus der Web-App scannen',
	'connect.retry': 'Erneut versuchen',
	'connect.unreachable': 'Unter dieser Adresse antwortet kein WireVault.',
	'connect.checkTitle': 'Stimmt die Adresse?',
	'connect.checkText':
		'Du findest sie im Browser in der Adresszeile, wenn du die Web-App offen hast.',
	// Not on the boards: the desktop app's texts (apps/desktop/src/locales).
	'connect.address':
		'Das ist keine gültige Server-Adresse. Nutze https, http nur in deinem eigenen Netz.',
	'connect.timeout':
		'Die Zeit ist abgelaufen. Starte das Verbinden noch einmal.',
	'connect.browserFailed': 'Der Browser ließ sich nicht öffnen.',
	'connect.failed':
		'Das Verbinden ist fehlgeschlagen. Versuche es noch einmal.',
	'connect.expired':
		'Die Sitzung für {server} ist beendet. Verbinde dich neu.',
	'scan.title': 'QR-Code scannen',
	'scan.close': 'Schließen',
	'scan.back': 'Zurück',
	'scan.torch': 'Licht einschalten',
	'scan.hint': 'Für ein Einmalpasswort oder zum Verbinden mit deinem Server',
	'scan.photos': 'Aus Fotos',
	'scan.type': 'Eintippen',
	'scan.deniedTitle': 'WireVault darf die Kamera nicht nutzen',
	'scan.deniedText':
		'Erlaube sie in den Einstellungen des Telefons, oder gib das Geheimnis von Hand ein.',
	'scan.settings': 'Einstellungen öffnen',
	'scan.manual': 'Von Hand eingeben',
	'update.title': 'Bitte aktualisiere die App',
	'update.text':
		'Dein Server ist neuer als diese App. Bis zum Update kannst du deinen Tresor lesen, aber nichts ändern.',
	'update.app': 'App {version}',
	'update.server': 'Server {server}, braucht mindestens App {min}',
	'update.store': 'Zum App Store',
	'update.readOnly': 'Nur lesen',
	'unlock.title': 'Tresor entsperren',
	'unlock.biometric': 'Mit Fingerabdruck entsperren',
	'unlock.busy': 'Wird entsperrt',
	'unlock.password': 'Master-Passwort',
	'unlock.submit': 'Entsperren',
	'unlock.forgot': 'Master-Passwort vergessen',
	// Not on the boards: the web app's and the desktop app's texts.
	'unlock.wrong': 'Master-Passwort falsch.',
	'unlock.mismatch':
		'Die Antwort des Servers passt nicht zu deinem Schlüssel. Gib hier nichts weiter ein und wende dich an deinen Administrator: Die Daten auf dem Server könnten manipuliert worden sein.',
	'unlock.error': 'Etwas ist schiefgelaufen. Bitte versuche es erneut.',
	'unlock.changed':
		'Dein Master-Passwort, dein Kontoschlüssel oder die Fingerabdrücke des Telefons haben sich geändert. Der Fingerabdruck ist deshalb aus. Entsperre mit deinem Master-Passwort und schalte ihn in den Einstellungen wieder ein.',
	'unlock.biometricFailed':
		'Das Entsperren mit dem Fingerabdruck hat nicht geklappt. Entsperre mit deinem Master-Passwort.',
	'biometric.title': 'Schneller entsperren',
	'biometric.text':
		'Öffne WireVault mit deinem Fingerabdruck. Das Master-Passwort brauchst du nur noch nach einem Neustart.',
	'biometric.noteTitle': 'Bleibt auf diesem Gerät',
	'biometric.noteText':
		'Dein Kontoschlüssel liegt verschlüsselt im Schlüsselspeicher des Telefons.',
	'biometric.enable': 'Fingerabdruck einschalten',
	'biometric.later': 'Jetzt nicht',
	'more.settings': 'Einstellungen',
	'more.lock': 'Jetzt sperren',
	'settings.title': 'Einstellungen',
	'settings.back': 'Zurück',
	'settings.security': 'Sicherheit',
	'settings.biometric': 'Mit Fingerabdruck entsperren',
	'settings.biometricText': 'Das Master-Passwort geht weiterhin.',
	// Not on the boards.
	'settings.biometricFailed':
		'Der Fingerabdruck ließ sich nicht einschalten.',
	'settings.lockOnLeave': 'Sperren beim Verlassen',
	'settings.lockOnLeaveText': 'Sonst nach 5 Minuten.',
	'settings.disconnect': 'App von diesem Konto trennen',
	'disconnect.label': 'Trennen',
	'disconnect.title': '{count} Änderungen sind noch nicht beim Server',
	'disconnect.titleOne': '1 Änderung ist noch nicht beim Server',
	'disconnect.text': 'Trennst du jetzt, gehen sie verloren.',
	'disconnect.changed': 'geändert um {time} Uhr',
	'disconnect.created': 'neu angelegt um {time} Uhr',
	'disconnect.untitled': 'Eintrag',
	'disconnect.stay': 'Verbunden bleiben',
	'disconnect.discard': 'Verwerfen und trennen',
};
