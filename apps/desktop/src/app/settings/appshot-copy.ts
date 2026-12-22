import type { BundledLocale } from '@/i18n'
import { redesignCopy } from '@/i18n/redesign-copy'
import { RU_PLURAL } from '@/i18n/ru_plural'

type Three = readonly [string, string, string]

// Arabic has six plural forms; the count is shown only when there is at least one link.
const AR_LINKS: Record<Intl.LDMLPluralRule, (formatted: string) => string> = {
  zero: formatted => `${formatted} رابط`,
  one: () => 'رابط واحد',
  two: () => 'رابطان',
  few: formatted => `${formatted} روابط`,
  many: formatted => `${formatted} رابطًا`,
  other: formatted => `${formatted} رابط`
}

const en = {
  subtitle: 'Show Hermes the window you are working in with one quick key press.',
  unavailable: 'Appshots need the Hermes desktop app.',
  explainerTitle: 'More than a screenshot',
  explainerTitleMac: 'Attach the window you’re working in',
  explainerLead: (key: string) =>
    `Press both ${key} keys at once and Hermes attaches the window in front to your draft. Nothing is sent until you send it.`,
  keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
  // The custom shortcut (Windows): `use` is what Hermes already uses the keys for.
  customShortcut: 'Custom shortcut',
  customShortcutDesc:
    'Select the keys, then press the shortcut you want. It needs at least one modifier key, such as Ctrl.',
  customShortcutLead: (keys: string) =>
    `Press ${keys} and Hermes attaches the window in front to your draft. Nothing is sent until you send it.`,
  stillActive: (keys: string) => `Still active: ${keys}.`,
  takenByHermes: (use: string) => `Hermes already uses this shortcut for “${use}” — pick a different one.`,
  keyUnsupported: 'Hermes can’t use this key in a shortcut. Pick a different one.',
  altGrWarning:
    'On keyboards with an AltGr key, such as German ones, this combination can type a character. While it is your appshot shortcut, you can’t type that character in any app.',
  shiftWarning:
    'This combination types a character, such as a capital letter. While it is your appshot shortcut, you can’t type that character in any app.',
  windowsKey: 'Windows can’t give Hermes a shortcut with the Windows key. Pick one with Ctrl, Alt or Shift.',
  summary: {
    image: 'Right now an appshot is just the picture, like a normal screenshot.',
    info: 'Beyond the picture, Hermes also reads which app and page the window shows.',
    full: 'This goes well beyond a screenshot: Hermes also reads all text in the window, even parts you would have to scroll to, and where its links lead.'
  },
  parts: {
    image: 'Picture of the window',
    info: 'App name, window title and web address',
    text: 'Window text, including parts outside the visible area',
    links: 'Where the links lead'
  },
  partsShort: { image: 'Picture', info: 'App · title · address', text: 'Window text', links: 'Links' },
  pause: 'Pause animation',
  play: 'Play animation',
  mac: 'Window text on macOS is coming later.',
  frontTitle: 'Only the window in front',
  frontText:
    'Hermes captures just the focused window you pressed the keys in. Other windows, apps and browser tabs are never included.',
  neverTitle: 'Never read, even in front',
  never: ['Password fields', 'Text in password manager apps', 'Sign-in and admin prompts (UAC)'] as Three,
  secretsTitle: 'Keys and tokens are hidden',
  secretsText:
    'API keys, tokens and passwords in the window text, title and links are removed on this PC before anything is sent. The picture itself is not changed.',
  askFirst: 'Sensitive apps and sites ask first',
  askFirstText:
    'Messengers and email apps, and their websites, ask before anything is captured, even the picture. So do password manager apps and the vaults Hermes recognizes in a browser, and from them never more than the picture and the app name is attached.',
  shortcut: 'Shortcut',
  capture: 'Capture',
  level: 'What an appshot includes',
  levelDesc: 'How much Hermes reads from the window.',
  image: 'Screenshot only',
  info: 'Screenshot + app info',
  full: 'Full context',
  pictureOnly: 'Just the picture, like a normal screenshot.',
  metadata:
    'The picture plus app name, window title and, in browsers, the web address. Hermes reads only the title and address bar.',
  content:
    'Everything Hermes can read in the window: its text, including messages outside the visible area, and where its links lead.',
  includes: 'Includes',
  after: 'After capture',
  afterDesc: 'Whether Hermes comes to the front once the appshot is in your draft.',
  shutterSound: 'Shutter sound',
  shutterSoundDesc: 'Play a short camera click when an appshot is taken. Muting sounds turns it off too.',
  forward: 'Bring Hermes forward',
  background: 'Stay in background',
  destination: 'Destination',
  auto: 'Automatic',
  current: 'Current chat',
  new: 'New chat',
  timing: 'Automatic uses the last chat you used in the past 60 seconds. Otherwise it starts a new draft.',
  sensitive: 'Sensitive apps and sites',
  ask: 'These apps and websites ask before anything is captured, even the picture. Turn on Always allow to skip the question for one of them: it then gives at most the screenshot and the app name, unless you choose more. Password manager apps and the vaults Hermes recognizes in a browser ask too. Once you always allow such an app, it is listed here.',
  allow: 'Always allow',
  alwaysFor: (app: string) => `Always allow for ${app}`,
  scopeFor: (app: string) => `What to attach for ${app}`,
  scopeMinimal: 'Screenshot and app name',
  removeFor: (app: string) => `Remove ${app}`,
  addApp: 'Add an app or website',
  addLabel: 'Program file or website',
  addHint: 'An app’s .exe file name, as Task Manager shows it under Details, or a website address, like mail.example.com or example.com/mail.',
  invalid: 'Enter a program file name that ends in .exe, like example.exe, or a website address, like mail.example.com.',
  duplicate: (app: string) => `${app} is already on the list.`,
  addPasswordManager: 'Password manager apps always ask first. Once you always allow one, it is listed here.',
  add: 'Add',
  reset: 'Reset list and permissions',
  empty: 'No sensitive apps or websites on the list. Password manager apps still ask first, unless you always allow them.',
  website: 'Website',
  passwordManagerRow: 'Password manager. Never more than the screenshot and the app name.',
  blocked: 'Protected apps',
  blockedDesc:
    'Hermes never attaches text, titles or addresses from password manager apps or the vaults it recognizes in a browser, even after you allow them. Windows sign-in, admin (UAC) and security prompts are never captured, not even the picture. This cannot be changed.',
  learnMore: 'Learn more',
  learnMoreDesc: 'How Hermes reads a window and hides secrets',
  learnRead:
    'Hermes reads window text through Windows UI Automation, the accessibility tree that screen readers use. It sees only what the app shares there, and only for the window in front.',
  learnSecrets:
    'Before anything is attached, Hermes hides text that looks like a password, API key, token or private key in the window text, title, address and links. This always happens on your PC and cannot be turned off.',
  learnPicture:
    'The picture itself is never changed. Anything visible on screen is in it, so check it before you send.',
  learnAdmin: 'Apps running as administrator give only the picture.',
  learnSites:
    'To spot a sensitive website, Hermes checks the address in the browsers it knows before it asks, even with Screenshot only. This check neither sends nor stores the address. If a website on the list still asks and Hermes can’t read the address, for example because a website is installed as an app, it asks every time and offers only Allow once. If another website on the list is limited to the screenshot and app name, it then attaches no more than that. Hermes asks about a password manager’s vault in a browser when the tab title names a password manager it knows. It also goes by the address, but only while a website on the list still asks or is limited in what it attaches. A vault it doesn’t recognize this way is captured without this question.',
  consentTitle: (app: string) => `${app} is marked as sensitive`,
  consentScope: {
    image: 'An appshot takes only the picture of this window.',
    minimal: 'An appshot takes only the picture of this window and the app name.'
  },
  consentChoice: {
    label: 'What to attach',
    minimal: 'Screenshot and app name only',
    info: 'Screenshot, app name, window title and address',
    full: 'Everything: also the window title, address, window text and links',
    /** Under `full`: what the window text can also hold, in a messenger or mail entry and anywhere else. */
    hiddenMessages: 'Can include messages that aren’t visible right now.',
    hiddenContent: 'Can include content that isn’t visible right now.'
  },
  consentAsk: 'Capture anyway?',
  unknownSiteTitle: 'Hermes couldn’t check which website this is',
  unknownSiteReason: (app: string) =>
    `Hermes couldn’t read the address in this ${app} window, so it can’t tell whether it shows a sensitive site like a messenger or email.`,
  passwordTitle: 'This looks like a password manager',
  passwordReason: {
    image:
      'Its text, title and address are never attached, only the picture. Any password visible in the window will be in the picture.',
    info:
      'Its text, title and address are never attached, only the picture and the app name. Any password visible in the window will be in the picture.',
    full:
      'Its text, title and address are never attached, only the picture and the app name. Any password visible in the window will be in the picture.'
  },
  passwordAsk: 'Attach the picture anyway?',
  once: 'Allow once',
  cancel: 'Cancel',
  remove: 'Remove',
  links: 'Links',
  hint:
    'An appshot includes more than the picture: window text, app, title and links. Click the appshot to see or remove them.',
  settings: 'Appshot settings',
  dismiss: 'Dismiss',
  attached: 'Attached to a draft. Nothing sent.',
  open: 'Open draft',
  elevated: (app: string) => `${app} runs as administrator, so only the picture and app info were attached.`,
  // Why nothing was attached. `failureCode` goes under those that leave the cause open; desktop.log has the same code.
  unidentified: 'Hermes couldn’t identify the window, so nothing was attached. Try again.',
  noPicture: 'Hermes got no picture of this window, so nothing was attached. Try again.',
  windowMoved: 'The window changed or was no longer in front when Hermes went to capture it, so nothing was attached. Click into it and try again.',
  unanswered: 'The question about this window wasn’t answered in time, so nothing was attached. Try again.',
  tooLong: 'The appshot took too long, so nothing was attached. Try again.',
  expired: 'This appshot request was no longer valid, so nothing was attached. Try again.',
  notAttached: 'Hermes took the picture but couldn’t attach it to a draft. Try again.',
  helperUnavailable:
    'Hermes’s appshot helper isn’t running, so nothing was attached. Check its status in the Appshots settings and try again.',
  failureCode: (code: string) => `Code: ${code}`,
  // Why the picture came without its window text, or with only some of it.
  textTooLate: 'The window text took too long, so only the picture was attached.',
  textContextChanged: 'The connection, the agent or the appshot setting changed before the window text was ready, so only the picture was attached.',
  textNotAttached: 'What Hermes read from the window couldn’t be attached. The picture is attached.',
  textIncomplete: 'Text incomplete',
  textGaps: {
    truncated: (characters: string) =>
      `This window has more text than Hermes attaches: only the first ${characters} characters are included.`,
    partial: 'Some of this window’s text couldn’t be read, so parts of it may be missing.'
  },
  // A guess about a browser's picture, never a statement: the same black can be the page's own.
  blackArea:
    'A large part of this picture is black. If a video was playing, the website may be blocking screenshots of it. The appshot was attached anyway.',
  blockedWindow: 'Hermes never captures sign-in, admin (UAC) and security prompts. Nothing was attached.',
  protectedWindow: (app: string) => `${app} blocks screenshots of its own window, so nothing was attached.`,
  /** That notice with how to allow it, in the app's own words for its setting in the same language. */
  protectedHints: {
    signal: (notice: string) => `${notice} To allow it, turn off “Screen security” in Signal’s Privacy settings.`
  },
  notInFront: (app: string) =>
    `${app} wasn’t in front anymore after you allowed it, so nothing was captured. Click into ${app} and try the shortcut again.`,
  appInfo: 'App info',
  readingText: 'Reading window text…',
  pictureUnavailable: 'Picture not available',
  infoBadge: 'Info',
  linkCount: (count: number, formatted: string) => (count === 1 ? '1 link' : `${formatted} links`),
  includesTip: (parts: string) => `Includes ${parts}`,
  appRow: 'App',
  removeApp: 'Remove app name',
  includedParts: { text: 'window text', links: 'link targets', url: 'the address', title: 'the window title' }
}

const COPY: Record<BundledLocale, typeof en> = {
  en,
  de: {
    subtitle: 'Zeigen Sie Hermes das Fenster, in dem Sie gerade arbeiten, mit einem kurzen Tastendruck.',
    unavailable: 'Appshots gibt es nur in der Hermes-Desktop-App.',
    explainerTitle: 'Mehr als ein Screenshot',
    explainerTitleMac: 'Hängen Sie das Fenster an, in dem Sie arbeiten',
    explainerLead: key =>
      `Drücken Sie beide ${key}-Tasten gleichzeitig, und Hermes hängt das Fenster im Vordergrund an Ihren Entwurf. Gesendet wird erst, wenn Sie es senden.`,
    keys: { alt: 'Alt', ctrl: 'Strg', command: '⌘' },
    customShortcut: 'Eigenes Tastaturkürzel',
    customShortcutDesc:
      'Klicken Sie auf die Tasten und drücken Sie dann das gewünschte Tastaturkürzel. Es braucht mindestens eine Zusatztaste, zum Beispiel Strg.',
    customShortcutLead: keys =>
      `Drücken Sie ${keys}, und Hermes hängt das Fenster im Vordergrund an Ihren Entwurf. Gesendet wird erst, wenn Sie es senden.`,
    stillActive: keys => `Weiterhin aktiv: ${keys}.`,
    takenByHermes: use => `Hermes verwendet dieses Tastaturkürzel bereits für „${use}“ — wählen Sie ein anderes.`,
    keyUnsupported: 'Diese Taste kann Hermes in einem Tastaturkürzel nicht verwenden. Wählen Sie eine andere.',
    altGrWarning:
      'Auf Tastaturen mit AltGr-Taste, zum Beispiel deutschen, kann diese Kombination ein Zeichen eingeben. Solange sie Ihr Appshot-Tastaturkürzel ist, können Sie dieses Zeichen in keiner App eingeben.',
    shiftWarning:
      'Mit dieser Kombination geben Sie ein Zeichen ein, zum Beispiel einen Großbuchstaben. Solange sie Ihr Appshot-Tastaturkürzel ist, können Sie dieses Zeichen in keiner App eingeben.',
    windowsKey: 'Windows kann Hermes kein Tastaturkürzel mit der Windows-Taste geben. Wählen Sie eines mit Strg, Alt oder Shift.',
    summary: {
      image: 'Im Moment ist ein Appshot nur das Bild, wie ein normaler Screenshot.',
      info: 'Neben dem Bild liest Hermes auch, welche App und welche Seite das Fenster zeigt.',
      full: 'Das geht deutlich über einen Screenshot hinaus: Hermes liest auch den gesamten Text im Fenster, selbst Teile, zu denen Sie erst scrollen müssten, und wohin seine Links führen.'
    },
    parts: {
      image: 'Bild des Fensters',
      info: 'App-Name, Fenstertitel und Webadresse',
      text: 'Fenstertext, auch außerhalb des sichtbaren Bereichs',
      links: 'Wohin die Links führen'
    },
    partsShort: { image: 'Bild', info: 'App · Titel · Adresse', text: 'Fenstertext', links: 'Links' },
    pause: 'Animation pausieren',
    play: 'Animation abspielen',
    mac: 'Fenstertext für macOS kommt später.',
    frontTitle: 'Nur das Fenster im Vordergrund',
    frontText:
      'Hermes erfasst nur das aktive Fenster, in dem Sie die Tasten gedrückt haben. Andere Fenster, Apps und Browser-Tabs sind nie dabei.',
    neverTitle: 'Nie gelesen, auch im Vordergrund',
    never: ['Passwortfelder', 'Text in Passwort-Manager-Apps', 'Anmelde- und Administratorabfragen (UAC)'],
    secretsTitle: 'Schlüssel und Tokens werden ausgeblendet',
    secretsText:
      'API-Schlüssel, Tokens und Passwörter im Fenstertext, im Titel und in Links werden auf diesem PC entfernt, bevor etwas gesendet wird. Das Bild selbst wird nicht verändert.',
    askFirst: 'Sensible Apps und Websites fragen zuerst',
    askFirstText:
      'Messenger und E-Mail-Apps fragen nach, bevor irgendetwas aufgenommen wird, auch das Bild. Das gilt auch für ihre Websites im Browser. Passwort-Manager-Apps und Passwort-Tresore, die Hermes im Browser erkennt, fragen ebenfalls nach, und von ihnen wird nie mehr als das Bild und der App-Name angehängt.',
    shortcut: 'Tastenkürzel',
    capture: 'Aufnahme',
    level: 'Was ein Appshot enthält',
    levelDesc: 'Wie viel Hermes aus dem Fenster liest.',
    image: 'Nur Screenshot',
    info: 'Screenshot + App-Infos',
    full: 'Voller Kontext',
    pictureOnly: 'Nur das Bild, wie ein normaler Screenshot.',
    metadata:
      'Das Bild plus App-Name, Fenstertitel und im Browser die Webadresse. Hermes liest nur Titel- und Adressleiste.',
    content:
      'Alles, was Hermes im Fenster lesen kann: den Text, auch Nachrichten außerhalb des sichtbaren Bereichs, und wohin die Links führen.',
    includes: 'Enthält',
    after: 'Nach der Aufnahme',
    afterDesc: 'Ob Hermes in den Vordergrund kommt, sobald der Appshot in Ihrem Entwurf ist.',
    shutterSound: 'Auslösergeräusch',
    shutterSoundDesc: 'Spielt ein kurzes Kamera-Klicken, wenn ein Appshot aufgenommen wird. Wenn Töne stummgeschaltet sind, ist es auch aus.',
    forward: 'Hermes in den Vordergrund holen',
    background: 'Im Hintergrund bleiben',
    destination: 'Ziel',
    auto: 'Automatisch',
    current: 'Aktueller Chat',
    new: 'Neuer Chat',
    timing:
      'Automatisch verwendet den zuletzt in den vergangenen 60 Sekunden genutzten Chat. Sonst entsteht ein neuer Entwurf.',
    sensitive: 'Sensible Apps und Websites',
    ask: 'Diese Apps und Websites fragen nach, bevor irgendetwas aufgenommen wird, auch das Bild. Mit „Immer erlauben“ entfällt die Frage für einen Eintrag: Angehängt werden dann höchstens der Screenshot und der App-Name, außer Sie wählen mehr. Passwort-Manager-Apps und Passwort-Tresore, die Hermes im Browser erkennt, fragen ebenfalls nach. Sobald Sie eine solche App immer erlauben, steht sie hier.',
    allow: 'Immer erlauben',
    alwaysFor: app => `Immer erlauben für ${app}`,
    scopeFor: app => `Was angehängt wird für ${app}`,
    scopeMinimal: 'Screenshot und App-Name',
    removeFor: app => `${app} entfernen`,
    addApp: 'App oder Website hinzufügen',
    addLabel: 'Programmdatei oder Website',
    addHint: 'Der Name der .exe-Datei der App, wie ihn der Task-Manager unter „Details“ zeigt, oder die Adresse einer Website, zum Beispiel mail.example.com oder example.com/mail.',
    invalid: 'Geben Sie einen Dateinamen ein, der auf .exe endet (zum Beispiel example.exe), oder eine Website-Adresse wie mail.example.com.',
    duplicate: app => `${app} steht schon auf der Liste.`,
    addPasswordManager: 'Passwort-Manager-Apps fragen immer zuerst nach. Sobald Sie eine immer erlauben, steht sie hier.',
    add: 'Hinzufügen',
    reset: 'Liste und Freigaben zurücksetzen',
    empty: 'Keine sensiblen Apps oder Websites auf der Liste. Passwort-Manager-Apps fragen weiterhin nach, außer Sie erlauben sie immer.',
    website: 'Website',
    passwordManagerRow: 'Passwort-Manager. Nie mehr als der Screenshot und der App-Name.',
    blocked: 'Geschützte Apps',
    blockedDesc:
      'Aus Passwort-Manager-Apps und aus Passwort-Tresoren, die es im Browser erkennt, hängt Hermes nie Text, Titel oder Adressen an, auch nicht, nachdem Sie sie erlaubt haben. Anmelde-, Administrator- (UAC) und Sicherheitsabfragen von Windows werden nie aufgenommen, auch nicht als Bild. Das lässt sich nicht ändern.',
    learnMore: 'Mehr erfahren',
    learnMoreDesc: 'Wie Hermes ein Fenster liest und Geheimnisse verbirgt',
    learnRead:
      'Hermes liest Fenstertext über Windows UI Automation, den Barrierefreiheitsbaum, den auch Screenreader nutzen. Es sieht nur, was die App dort bereitstellt, und nur für das Fenster im Vordergrund.',
    learnSecrets:
      'Bevor etwas angehängt wird, verbirgt Hermes in Fenstertext, Titel, Adresse und Links alles, was wie ein Passwort, API-Schlüssel, Token oder privater Schlüssel aussieht. Das passiert immer auf Ihrem PC und lässt sich nicht abschalten.',
    learnPicture:
      'Das Bild selbst wird nie verändert. Was auf dem Bildschirm zu sehen ist, ist auch im Bild. Prüfen Sie es deshalb vor dem Senden.',
    learnAdmin: 'Apps, die als Administrator laufen, liefern nur das Bild.',
    learnSites:
      'Um eine sensible Website zu erkennen, prüft Hermes in den Browsern, die es kennt, vor der Frage die Adresse, auch bei „Nur Screenshot“. Diese Prüfung sendet und speichert die Adresse nicht. Fragt noch eine Website auf der Liste nach und kann Hermes die Adresse nicht lesen, zum Beispiel bei einer als App installierten Website, fragt es jedes Mal nach und bietet nur „Einmal erlauben“ an. Ist eine andere Website auf der Liste auf Screenshot und App-Name begrenzt, wird auch dann höchstens das angehängt. Bei einem Passwort-Tresor im Browser fragt Hermes nach, wenn der Tab-Titel einen Passwort-Manager nennt, den es kennt. Nach der Adresse richtet es sich dabei nur, solange auf der Liste eine Website steht, die noch nachfragt oder von der nicht alles angehängt werden darf. Einen Tresor, den es so nicht erkennt, nimmt es ohne diese Frage auf.',
    consentTitle: app => `${app} ist als sensibel markiert`,
    consentScope: {
      image: 'Ein Appshot nimmt nur das Bild dieses Fensters auf.',
      minimal: 'Ein Appshot nimmt nur das Bild dieses Fensters und den App-Namen auf.'
    },
    consentChoice: {
      label: 'Was angehängt wird',
      minimal: 'Nur Screenshot und App-Name',
      info: 'Screenshot, App-Name, Fenstertitel und Adresse',
      full: 'Alles: auch Fenstertitel, Adresse, Fenstertext und Links',
      hiddenMessages: 'Kann auch Nachrichten enthalten, die gerade nicht zu sehen sind.',
      hiddenContent: 'Kann auch Inhalte enthalten, die gerade nicht zu sehen sind.'
    },
    consentAsk: 'Trotzdem aufnehmen?',
    unknownSiteTitle: 'Hermes konnte nicht prüfen, welche Website das ist',
    unknownSiteReason: app =>
      `Hermes konnte die Adresse in diesem Fenster von ${app} nicht lesen und kann daher nicht erkennen, ob es eine sensible Website zeigt, etwa einen Messenger oder ein E-Mail-Postfach.`,
    passwordTitle: 'Das sieht nach einem Passwort-Manager aus',
    passwordReason: {
      image:
        'Text, Titel und Adresse werden nie angehängt, nur das Bild. Jedes im Fenster sichtbare Passwort ist auf dem Bild zu sehen.',
      info:
        'Text, Titel und Adresse werden nie angehängt, nur das Bild und der App-Name. Jedes im Fenster sichtbare Passwort ist auf dem Bild zu sehen.',
      full:
        'Text, Titel und Adresse werden nie angehängt, nur das Bild und der App-Name. Jedes im Fenster sichtbare Passwort ist auf dem Bild zu sehen.'
    },
    passwordAsk: 'Bild trotzdem anhängen?',
    once: 'Einmal erlauben',
    cancel: 'Abbrechen',
    remove: 'Entfernen',
    links: 'Links',
    hint:
      'Ein Appshot enthält mehr als das Bild: Fenstertext, App, Titel und Links. Klicken Sie auf den Appshot, um sie anzusehen oder zu entfernen.',
    settings: 'Appshot-Einstellungen',
    dismiss: 'Schließen',
    attached: 'Am Entwurf angehängt. Nichts gesendet.',
    open: 'Entwurf öffnen',
    elevated: app => `${app} läuft als Administrator, daher wurden nur das Bild und die App-Infos angehängt.`,
    unidentified: 'Hermes konnte das Fenster nicht erkennen, daher wurde nichts angehängt. Versuchen Sie es erneut.',
    noPicture: 'Hermes hat kein Bild von diesem Fenster erhalten, daher wurde nichts angehängt. Versuchen Sie es erneut.',
    windowMoved: 'Das Fenster hatte sich geändert oder war nicht mehr im Vordergrund, als Hermes es aufnehmen wollte, daher wurde nichts angehängt. Klicken Sie in das Fenster und versuchen Sie es erneut.',
    unanswered: 'Die Frage zu diesem Fenster wurde nicht rechtzeitig beantwortet, daher wurde nichts angehängt. Versuchen Sie es erneut.',
    tooLong: 'Der Appshot hat zu lange gedauert, daher wurde nichts angehängt. Versuchen Sie es erneut.',
    expired: 'Diese Appshot-Anforderung war nicht mehr gültig, daher wurde nichts angehängt. Versuchen Sie es erneut.',
    notAttached: 'Hermes hat das Bild aufgenommen, konnte es aber an keinen Entwurf anhängen. Versuchen Sie es erneut.',
    helperUnavailable:
      'Das Appshot-Hilfsprogramm von Hermes läuft nicht, daher wurde nichts angehängt. Prüfen Sie den Status in den Appshot-Einstellungen und versuchen Sie es erneut.',
    failureCode: code => `Code: ${code}`,
    textTooLate: 'Der Fenstertext hat zu lange gebraucht, daher wurde nur das Bild angehängt.',
    textContextChanged: 'Die Verbindung, der Agent oder die Appshot-Einstellung hat sich geändert, bevor der Fenstertext bereit war. Daher wurde nur das Bild angehängt.',
    textNotAttached: 'Was Hermes aus dem Fenster gelesen hat, konnte nicht angehängt werden. Das Bild ist angehängt.',
    textIncomplete: 'Text unvollständig',
    textGaps: {
      truncated: characters =>
        `Dieses Fenster enthält mehr Text, als Hermes anhängt: Nur die ersten ${characters} Zeichen sind enthalten.`,
      partial: 'Ein Teil des Fenstertexts konnte nicht gelesen werden, daher fehlt möglicherweise etwas.'
    },
    blackArea:
      'Ein großer Teil dieses Bildes ist schwarz. Falls gerade ein Video lief, blockiert die Website möglicherweise Screenshots davon. Der Appshot wurde trotzdem angehängt.',
    blockedWindow: 'Hermes nimmt Anmelde-, Administrator- (UAC) und Sicherheitsabfragen nie auf. Es wurde nichts angehängt.',
    protectedWindow: app => `${app} blockiert Screenshots des eigenen Fensters, daher wurde nichts angehängt.`,
    protectedHints: {
      signal: notice => `${notice} Um es zu erlauben, deaktivieren Sie „Bildschirmschutz“ in den Datenschutz-Einstellungen von Signal.`
    },
    notInFront: app =>
      `${app} war nach Ihrer Freigabe nicht mehr im Vordergrund, daher wurde nichts aufgenommen. Klicken Sie in ${app} und versuchen Sie die Tastenkombination erneut.`,
    appInfo: 'App-Infos',
    readingText: 'Fenstertext wird gelesen…',
    pictureUnavailable: 'Bild nicht verfügbar',
    infoBadge: 'Info',
    linkCount: (count, formatted) => (count === 1 ? '1 Link' : `${formatted} Links`),
    includesTip: parts => `Enthält ${parts}`,
    appRow: 'App',
    removeApp: 'App-Namen entfernen',
    includedParts: { text: 'Fenstertext', links: 'Linkziele', url: 'die Adresse', title: 'den Fenstertitel' }
  },
  es: {
    subtitle: 'Muestra a Hermes la ventana en la que trabajas con una pulsación rápida.',
    unavailable: 'Los Appshots necesitan la app de escritorio de Hermes.',
    explainerTitle: 'Más que una captura',
    explainerTitleMac: 'Adjunta la ventana en la que trabajas',
    explainerLead: key =>
      `Pulsa las dos teclas ${key} a la vez y Hermes adjunta la ventana activa a tu borrador. No se envía nada hasta que lo envíes tú.`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: 'Atajo propio',
    customShortcutDesc:
      'Selecciona las teclas y pulsa el atajo que quieras. Necesita al menos una tecla modificadora, como Ctrl.',
    customShortcutLead: keys =>
      `Pulsa ${keys} y Hermes adjunta la ventana activa a tu borrador. No se envía nada hasta que lo envíes tú.`,
    stillActive: keys => `Sigue activo: ${keys}.`,
    takenByHermes: use => `Hermes ya usa este atajo para «${use}» — elige uno diferente.`,
    keyUnsupported: 'Hermes no puede usar esta tecla en un atajo. Elige otra.',
    altGrWarning:
      'En los teclados con tecla AltGr, como los alemanes, esta combinación puede escribir un carácter. Mientras sea tu atajo de Appshot, no podrás escribir ese carácter en ninguna app.',
    shiftWarning:
      'Esta combinación escribe un carácter, por ejemplo una mayúscula. Mientras sea tu atajo de Appshot, no podrás escribir ese carácter en ninguna app.',
    windowsKey: 'Windows no puede dar a Hermes un atajo con la tecla Windows. Elige uno con Ctrl, Alt o Shift.',
    summary: {
      image: 'Ahora mismo un Appshot es solo la imagen, como una captura normal.',
      info: 'Además de la imagen, Hermes lee qué app y qué página muestra la ventana.',
      full: 'Esto va mucho más allá de una captura: Hermes también lee todo el texto de la ventana, incluso lo que tendrías que desplazar para ver, y adónde llevan sus enlaces.'
    },
    parts: {
      image: 'Imagen de la ventana',
      info: 'Nombre de la app, título de la ventana y dirección web',
      text: 'Texto de la ventana, también fuera de la zona visible',
      links: 'Adónde llevan los enlaces'
    },
    partsShort: { image: 'Imagen', info: 'App · título · dirección', text: 'Texto', links: 'Enlaces' },
    pause: 'Pausar animación',
    play: 'Reproducir animación',
    mac: 'El texto de ventanas llegará más adelante a macOS.',
    frontTitle: 'Solo la ventana activa',
    frontText:
      'Hermes captura solo la ventana activa en la que pulsaste las teclas. Nunca incluye otras ventanas, apps ni pestañas del navegador.',
    neverTitle: 'Nunca se lee, ni siquiera en primer plano',
    never: ['Campos de contraseña', 'Texto de las apps de gestión de contraseñas', 'Avisos de inicio de sesión y de administrador (UAC)'],
    secretsTitle: 'Las claves y los tokens se ocultan',
    secretsText:
      'Las claves de API, los tokens y las contraseñas del texto de la ventana, del título y de los enlaces se eliminan en tu PC antes de enviar nada. La imagen en sí no se modifica.',
    askFirst: 'Las apps y webs sensibles preguntan antes',
    askFirstText:
      'Las apps de mensajería y correo, y sus webs, preguntan antes de capturar nada, ni siquiera la imagen. Las apps de gestión de contraseñas y las bóvedas que Hermes reconoce en un navegador también, y de ellas nunca se adjunta más que la imagen y el nombre de la app.',
    shortcut: 'Atajo',
    capture: 'Captura',
    level: 'Qué incluye un Appshot',
    levelDesc: 'Cuánto lee Hermes de la ventana.',
    image: 'Solo captura',
    info: 'Captura + datos de la app',
    full: 'Contexto completo',
    pictureOnly: 'Solo la imagen, como una captura normal.',
    metadata:
      'La imagen más el nombre de la app, el título de la ventana y, en navegadores, la dirección web. Hermes solo lee la barra de título y la de direcciones.',
    content:
      'Todo lo que Hermes puede leer en la ventana: su texto, incluso mensajes fuera de la zona visible, y adónde llevan sus enlaces.',
    includes: 'Incluye',
    after: 'Tras capturar',
    afterDesc: 'Si Hermes pasa al frente cuando el Appshot ya está en tu borrador.',
    shutterSound: 'Sonido del obturador',
    shutterSoundDesc: 'Reproduce un breve clic de cámara al tomar un Appshot. Si silencias los sonidos, también se apaga.',
    forward: 'Mostrar Hermes',
    background: 'Seguir en segundo plano',
    destination: 'Destino',
    auto: 'Automático',
    current: 'Chat actual',
    new: 'Nuevo chat',
    timing: 'Automático usa el último chat utilizado en los últimos 60 segundos. Si no hay ninguno, crea un borrador.',
    sensitive: 'Apps y webs sensibles',
    ask: 'Estas apps y webs preguntan antes de capturar nada, ni siquiera la imagen. Activa Permitir siempre para que una de ellas deje de preguntar: entonces da como máximo la captura y el nombre de la app, salvo que elijas más. Las apps de gestión de contraseñas y las bóvedas que Hermes reconoce en un navegador también preguntan. Cuando permites siempre una de esas apps, aparece aquí.',
    allow: 'Permitir siempre',
    alwaysFor: app => `Permitir siempre para ${app}`,
    scopeFor: app => `Qué se adjunta para ${app}`,
    scopeMinimal: 'Captura y nombre de la app',
    removeFor: app => `Quitar ${app}`,
    addApp: 'Añadir una app o web',
    addLabel: 'Programa o sitio web',
    addHint: 'El nombre del archivo .exe de la app, como aparece en Detalles del Administrador de tareas, o la dirección de una web, como mail.example.com o example.com/mail.',
    invalid: 'Escribe un nombre de archivo que termine en .exe, por ejemplo example.exe, o la dirección de una web, como mail.example.com.',
    duplicate: app => `${app} ya está en la lista.`,
    addPasswordManager: 'Las apps de gestión de contraseñas siempre preguntan antes. Cuando permites una siempre, aparece aquí.',
    add: 'Añadir',
    reset: 'Restablecer lista y permisos',
    empty: 'No hay apps ni webs sensibles en la lista. Las apps de gestión de contraseñas siguen preguntando antes, salvo que las permitas siempre.',
    website: 'Sitio web',
    passwordManagerRow: 'Gestor de contraseñas. Nunca más que la captura y el nombre de la app.',
    blocked: 'Apps protegidas',
    blockedDesc:
      'Hermes nunca adjunta texto, títulos ni direcciones de las apps de gestión de contraseñas ni de las bóvedas que reconoce en un navegador, ni siquiera después de que las permitas. Los avisos de inicio de sesión, de administrador (UAC) y de seguridad de Windows no se capturan nunca, ni siquiera como imagen. Esto no se puede cambiar.',
    learnMore: 'Más información',
    learnMoreDesc: 'Cómo lee Hermes una ventana y oculta secretos',
    learnRead:
      'Hermes lee el texto de la ventana con Windows UI Automation, el árbol de accesibilidad que usan los lectores de pantalla. Solo ve lo que la app comparte ahí, y solo en la ventana activa.',
    learnSecrets:
      'Antes de adjuntar nada, Hermes oculta lo que parezca una contraseña, clave de API, token o clave privada en el texto, el título, la dirección y los enlaces. Siempre ocurre en tu PC y no se puede desactivar.',
    learnPicture:
      'La imagen nunca se modifica. Lo que se ve en pantalla está en ella, así que revísala antes de enviar.',
    learnAdmin: 'Las apps que se ejecutan como administrador solo dan la imagen.',
    learnSites:
      'Para reconocer una web sensible, Hermes mira la dirección en los navegadores que conoce antes de preguntar, incluso con Solo captura. Esta comprobación no envía ni guarda la dirección. Si alguna web de la lista sigue preguntando y Hermes no puede leer la dirección, por ejemplo porque la web está instalada como app, pregunta cada vez y solo ofrece Permitir una vez. Si otra web de la lista está limitada a la captura y el nombre de la app, tampoco entonces se adjunta más que eso. Hermes pregunta por la bóveda de un gestor de contraseñas en un navegador cuando el título de la pestaña nombra un gestor que conoce. También se guía por la dirección, pero solo mientras alguna web de la lista siga preguntando o tenga limitado lo que se adjunta. Una bóveda que no reconoce así se captura sin esta pregunta.',
    consentTitle: app => `${app} está marcada como sensible`,
    consentScope: {
      image: 'Un Appshot toma solo la imagen de esta ventana.',
      minimal: 'Un Appshot toma solo la imagen de esta ventana y el nombre de la app.'
    },
    consentChoice: {
      label: 'Qué se adjunta',
      minimal: 'Solo captura y nombre de la app',
      info: 'Captura, nombre de la app, título de la ventana y dirección',
      full: 'Todo: también el título de la ventana, la dirección, el texto y los enlaces',
      hiddenMessages: 'Puede incluir mensajes que ahora mismo no se ven.',
      hiddenContent: 'Puede incluir contenido que ahora mismo no se ve.'
    },
    consentAsk: '¿Capturar de todos modos?',
    unknownSiteTitle: 'Hermes no pudo comprobar qué web es esta',
    unknownSiteReason: app =>
      `Hermes no pudo leer la dirección en esta ventana de ${app}, así que no sabe si muestra una web sensible, como una de mensajería o de correo.`,
    passwordTitle: 'Esto parece un gestor de contraseñas',
    passwordReason: {
      image:
        'Su texto, su título y su dirección nunca se adjuntan, solo la imagen. Cualquier contraseña visible en la ventana aparecerá en la imagen.',
      info:
        'Su texto, su título y su dirección nunca se adjuntan, solo la imagen y el nombre de la app. Cualquier contraseña visible en la ventana aparecerá en la imagen.',
      full:
        'Su texto, su título y su dirección nunca se adjuntan, solo la imagen y el nombre de la app. Cualquier contraseña visible en la ventana aparecerá en la imagen.'
    },
    passwordAsk: '¿Adjuntar la imagen de todos modos?',
    once: 'Permitir una vez',
    cancel: 'Cancelar',
    remove: 'Quitar',
    links: 'Enlaces',
    hint:
      'Un Appshot incluye más que la imagen: texto de la ventana, app, título y enlaces. Haz clic en el Appshot para verlos o quitarlos.',
    settings: 'Ajustes de Appshots',
    dismiss: 'Cerrar',
    attached: 'Adjunto al borrador. No se envió nada.',
    open: 'Abrir borrador',
    elevated: app => `${app} se ejecuta como administrador, así que solo se adjuntaron la imagen y los datos de la app.`,
    unidentified: 'Hermes no pudo identificar la ventana, así que no se adjuntó nada. Inténtalo de nuevo.',
    noPicture: 'Hermes no obtuvo ninguna imagen de esta ventana, así que no se adjuntó nada. Inténtalo de nuevo.',
    windowMoved: 'La ventana cambió o ya no estaba en primer plano cuando Hermes iba a capturarla, así que no se adjuntó nada. Haz clic en ella e inténtalo de nuevo.',
    unanswered: 'No se respondió a tiempo a la pregunta sobre esta ventana, así que no se adjuntó nada. Inténtalo de nuevo.',
    tooLong: 'El Appshot tardó demasiado, así que no se adjuntó nada. Inténtalo de nuevo.',
    expired: 'Esta solicitud de Appshot ya no era válida, así que no se adjuntó nada. Inténtalo de nuevo.',
    notAttached: 'Hermes tomó la imagen, pero no pudo adjuntarla a un borrador. Inténtalo de nuevo.',
    helperUnavailable:
      'El componente de Hermes que toma los Appshots no está en marcha, así que no se adjuntó nada. Comprueba su estado en los ajustes de Appshots e inténtalo de nuevo.',
    failureCode: code => `Código: ${code}`,
    textTooLate: 'El texto de la ventana tardó demasiado, así que solo se adjuntó la imagen.',
    textContextChanged: 'La conexión, el agente o el ajuste de los Appshots cambió antes de que el texto de la ventana estuviera listo, así que solo se adjuntó la imagen.',
    textNotAttached: 'No se pudo adjuntar lo que Hermes leyó de la ventana. La imagen está adjunta.',
    textIncomplete: 'Texto incompleto',
    textGaps: {
      truncated: characters =>
        `Esta ventana tiene más texto del que Hermes adjunta: solo se incluyen los primeros ${characters} caracteres.`,
      partial: 'No se pudo leer parte del texto de esta ventana, así que puede faltar algo.'
    },
    blackArea:
      'Gran parte de esta imagen está en negro. Si se estaba reproduciendo un vídeo, es posible que el sitio web bloquee sus capturas. El Appshot se adjuntó de todos modos.',
    blockedWindow: 'Hermes nunca captura avisos de inicio de sesión, de administrador (UAC) ni de seguridad. No se adjuntó nada.',
    protectedWindow: app => `${app} bloquea las capturas de su propia ventana, así que no se adjuntó nada.`,
    protectedHints: {
      signal: notice => `${notice} Para permitirlas, desactiva «Seguridad de la pantalla» en los ajustes de Privacidad de Signal.`
    },
    notInFront: app =>
      `${app} ya no estaba en primer plano después de que lo permitieras, así que no se capturó nada. Haz clic en ${app} y vuelve a usar el atajo.`,
    appInfo: 'Datos de la app',
    readingText: 'Leyendo el texto de la ventana…',
    pictureUnavailable: 'Imagen no disponible',
    infoBadge: 'Info',
    linkCount: (count, formatted) => (count === 1 ? '1 enlace' : `${formatted} enlaces`),
    includesTip: parts => `Incluye ${parts}`,
    appRow: 'App',
    removeApp: 'Quitar nombre de la app',
    includedParts: { text: 'el texto de la ventana', links: 'los destinos de los enlaces', url: 'la dirección', title: 'el título de la ventana' }
  },
  fr: {
    subtitle: 'Montrez à Hermes la fenêtre sur laquelle vous travaillez, d’une simple pression de touches.',
    unavailable: 'Les Appshots nécessitent l’application de bureau Hermes.',
    explainerTitle: 'Plus qu’une capture',
    explainerTitleMac: 'Joignez la fenêtre dans laquelle vous travaillez',
    explainerLead: key =>
      `Appuyez sur les deux touches ${key} en même temps : Hermes joint la fenêtre active à votre brouillon. Rien n’est envoyé tant que vous ne l’envoyez pas.`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: 'Raccourci personnalisé',
    customShortcutDesc:
      'Sélectionnez les touches, puis appuyez sur le raccourci voulu. Il faut au moins une touche modificateur, comme Ctrl.',
    customShortcutLead: keys =>
      `Appuyez sur ${keys} : Hermes joint la fenêtre active à votre brouillon. Rien n’est envoyé tant que vous ne l’envoyez pas.`,
    stillActive: keys => `Toujours actif : ${keys}.`,
    takenByHermes: use => `Hermes utilise déjà ce raccourci pour « ${use} » — choisissez-en un autre.`,
    keyUnsupported: 'Hermes ne peut pas utiliser cette touche dans un raccourci. Choisissez-en une autre.',
    altGrWarning:
      'Sur les claviers dotés d’une touche AltGr, comme les claviers français ou allemands, cette combinaison peut saisir un caractère. Tant qu’elle est votre raccourci Appshot, vous ne pouvez saisir ce caractère dans aucune application.',
    shiftWarning:
      'Cette combinaison saisit un caractère, par exemple une majuscule. Tant qu’elle est votre raccourci Appshot, vous ne pouvez saisir ce caractère dans aucune application.',
    windowsKey: 'Windows ne peut pas donner à Hermes un raccourci avec la touche Windows. Choisissez-en un avec Ctrl, Alt ou Shift.',
    summary: {
      image: 'Pour l’instant, un Appshot n’est que l’image, comme une capture normale.',
      info: 'En plus de l’image, Hermes lit quelle appli et quelle page la fenêtre affiche.',
      full: 'Cela va bien au-delà d’une capture : Hermes lit aussi tout le texte de la fenêtre, même les parties qu’il faudrait faire défiler, et la destination de ses liens.'
    },
    parts: {
      image: 'Image de la fenêtre',
      info: 'Nom de l’appli, titre de la fenêtre et adresse web',
      text: 'Texte de la fenêtre, même hors de la zone visible',
      links: 'Destination des liens'
    },
    partsShort: { image: 'Image', info: 'Appli · titre · adresse', text: 'Texte', links: 'Liens' },
    pause: 'Suspendre l’animation',
    play: 'Lire l’animation',
    mac: 'Le texte des fenêtres arrivera plus tard sur macOS.',
    frontTitle: 'Seulement la fenêtre active',
    frontText:
      'Hermes ne capture que la fenêtre active dans laquelle vous avez appuyé sur les touches. Les autres fenêtres, applis et onglets du navigateur n’en font jamais partie.',
    neverTitle: 'Jamais lu, même au premier plan',
    never: ['Les champs de mot de passe', 'Le texte des applis de gestion de mots de passe', 'Les invites de connexion et d’administrateur (UAC)'],
    secretsTitle: 'Les clés et les jetons sont masqués',
    secretsText:
      'Les clés d’API, jetons et mots de passe présents dans le texte de la fenêtre, le titre et les liens sont supprimés sur votre PC avant tout envoi. L’image elle-même n’est pas modifiée.',
    askFirst: 'Les applis et sites sensibles demandent d’abord',
    askFirstText:
      'Les messageries et les applis de courriel, ainsi que leurs sites web, demandent avant toute capture, même de l’image. Les applis de gestion de mots de passe et les coffres que Hermes reconnaît dans un navigateur aussi, et jamais plus que leur image et le nom de l’appli n’est joint.',
    shortcut: 'Raccourci',
    capture: 'Capture',
    level: 'Contenu d’un Appshot',
    levelDesc: 'Ce que Hermes lit dans la fenêtre.',
    image: 'Capture seule',
    info: 'Capture + infos de l’appli',
    full: 'Contexte complet',
    pictureOnly: 'Seulement l’image, comme une capture normale.',
    metadata:
      'L’image, plus le nom de l’appli, le titre de la fenêtre et, dans un navigateur, l’adresse web. Hermes ne lit que la barre de titre et la barre d’adresse.',
    content:
      'Tout ce que Hermes peut lire dans la fenêtre : son texte, même les messages hors de la zone visible, et la destination de ses liens.',
    includes: 'Comprend',
    after: 'Après la capture',
    afterDesc: 'Si Hermes passe au premier plan une fois l’Appshot dans votre brouillon.',
    shutterSound: 'Son de l’obturateur',
    shutterSoundDesc: 'Joue un bref déclic d’appareil photo à chaque Appshot. Couper les sons le désactive aussi.',
    forward: 'Afficher Hermes au premier plan',
    background: 'Rester en arrière-plan',
    destination: 'Destination',
    auto: 'Automatique',
    current: 'Discussion actuelle',
    new: 'Nouvelle discussion',
    timing:
      'Le mode automatique choisit la dernière discussion utilisée dans les 60 dernières secondes. Sinon, il crée un brouillon.',
    sensitive: 'Applis et sites sensibles',
    ask: 'Ces applis et sites web demandent avant toute capture, même de l’image. Activez Toujours autoriser pour que l’un d’eux ne demande plus : il donne alors au plus la capture et le nom de l’appli, sauf si vous choisissez davantage. Les applis de gestion de mots de passe et les coffres que Hermes reconnaît dans un navigateur demandent aussi. Une fois que vous autorisez toujours une de ces applis, elle apparaît ici.',
    allow: 'Toujours autoriser',
    alwaysFor: app => `Toujours autoriser pour ${app}`,
    scopeFor: app => `Ce qui est joint pour ${app}`,
    scopeMinimal: 'Capture et nom de l’appli',
    removeFor: app => `Retirer ${app}`,
    addApp: 'Ajouter une appli ou un site',
    addLabel: 'Programme ou site web',
    addHint: 'Le nom du fichier .exe de l’appli, tel qu’il apparaît dans l’onglet Détails du Gestionnaire des tâches, ou l’adresse d’un site, comme mail.example.com ou example.com/mail.',
    invalid: 'Saisissez un nom de fichier se terminant par .exe, par exemple example.exe, ou l’adresse d’un site, comme mail.example.com.',
    duplicate: app => `${app} est déjà dans la liste.`,
    addPasswordManager: 'Les applis de gestion de mots de passe demandent toujours d’abord. Une fois que vous en autorisez une toujours, elle apparaît ici.',
    add: 'Ajouter',
    reset: 'Réinitialiser la liste et les autorisations',
    empty: 'Aucune appli ni aucun site sensible dans la liste. Les applis de gestion de mots de passe demandent encore avant, sauf si vous les autorisez toujours.',
    website: 'Site web',
    passwordManagerRow: 'Gestionnaire de mots de passe. Jamais plus que la capture et le nom de l’appli.',
    blocked: 'Applis protégées',
    blockedDesc:
      'Hermes ne joint jamais le texte, le titre ni l’adresse d’une appli de gestion de mots de passe ou d’un coffre qu’il reconnaît dans un navigateur, même après votre autorisation. Les invites de connexion, d’administrateur (UAC) et de sécurité de Windows ne sont jamais capturées, pas même en image. Ce réglage ne peut pas être modifié.',
    learnMore: 'En savoir plus',
    learnMoreDesc: 'Comment Hermes lit une fenêtre et masque les secrets',
    learnRead:
      'Hermes lit le texte des fenêtres avec Windows UI Automation, l’arbre d’accessibilité qu’utilisent les lecteurs d’écran. Il ne voit que ce que l’appli y expose, et seulement dans la fenêtre active.',
    learnSecrets:
      'Avant toute pièce jointe, Hermes masque ce qui ressemble à un mot de passe, une clé d’API, un jeton ou une clé privée dans le texte, le titre, l’adresse et les liens. Cela se fait toujours sur votre PC et ne peut pas être désactivé.',
    learnPicture:
      'L’image elle-même n’est jamais modifiée. Tout ce qui est visible à l’écran s’y trouve : vérifiez-la avant l’envoi.',
    learnAdmin: 'Les applis exécutées en tant qu’administrateur ne donnent que l’image.',
    learnSites:
      'Pour repérer un site sensible, Hermes vérifie l’adresse dans les navigateurs qu’il connaît avant de demander, même avec Capture seule. Cette vérification n’envoie pas l’adresse et ne la conserve pas. Si un site de la liste demande encore et que Hermes ne peut pas lire l’adresse, par exemple parce qu’un site est installé comme appli, il demande à chaque fois et propose seulement Autoriser une fois. Si un autre site de la liste est limité à la capture et au nom de l’appli, rien de plus n’est joint dans ce cas non plus. Pour le coffre d’un gestionnaire de mots de passe dans un navigateur, Hermes demande lorsque le titre de l’onglet nomme un gestionnaire qu’il connaît. Il se fie aussi à l’adresse, mais seulement tant qu’un site de la liste demande encore ou que ce qui en est joint est limité. Un coffre qu’il ne reconnaît pas ainsi est capturé sans cette question.',
    consentTitle: app => `${app} est marquée comme sensible`,
    consentScope: {
      image: 'Un Appshot prend seulement l’image de cette fenêtre.',
      minimal: 'Un Appshot prend seulement l’image de cette fenêtre et le nom de l’appli.'
    },
    consentChoice: {
      label: 'Ce qui est joint',
      minimal: 'Capture et nom de l’appli uniquement',
      info: 'Capture, nom de l’appli, titre de la fenêtre et adresse',
      full: 'Tout : aussi le titre de la fenêtre, l’adresse, le texte et les liens',
      hiddenMessages: 'Peut inclure des messages qui ne sont pas visibles en ce moment.',
      hiddenContent: 'Peut inclure du contenu qui n’est pas visible en ce moment.'
    },
    consentAsk: 'Capturer quand même ?',
    unknownSiteTitle: 'Hermes n’a pas pu vérifier de quel site il s’agit',
    unknownSiteReason: app =>
      `Hermes n’a pas pu lire l’adresse dans cette fenêtre ${app} et ne peut donc pas savoir si elle affiche un site sensible, comme une messagerie ou des courriels.`,
    passwordTitle: 'Cela ressemble à un gestionnaire de mots de passe',
    passwordReason: {
      image:
        'Son texte, son titre et son adresse ne sont jamais joints, seulement l’image. Tout mot de passe visible dans la fenêtre figurera sur l’image.',
      info:
        'Son texte, son titre et son adresse ne sont jamais joints, seulement l’image et le nom de l’appli. Tout mot de passe visible dans la fenêtre figurera sur l’image.',
      full:
        'Son texte, son titre et son adresse ne sont jamais joints, seulement l’image et le nom de l’appli. Tout mot de passe visible dans la fenêtre figurera sur l’image.'
    },
    passwordAsk: 'Joindre l’image quand même ?',
    once: 'Autoriser une fois',
    cancel: 'Annuler',
    remove: 'Retirer',
    links: 'Liens',
    hint:
      'Un Appshot contient plus que l’image : texte de la fenêtre, app, titre et liens. Cliquez sur l’Appshot pour les voir ou les retirer.',
    settings: 'Réglages des Appshots',
    dismiss: 'Fermer',
    attached: 'Joint au brouillon. Rien n’a été envoyé.',
    open: 'Ouvrir le brouillon',
    elevated: app => `${app} s’exécute en tant qu’administrateur : seuls l’image et les infos de l’app ont été joints.`,
    unidentified: 'Hermes n’a pas pu identifier la fenêtre, donc rien n’a été joint. Réessayez.',
    noPicture: 'Hermes n’a obtenu aucune image de cette fenêtre, donc rien n’a été joint. Réessayez.',
    windowMoved: 'La fenêtre avait changé ou n’était plus au premier plan au moment de la capture, donc rien n’a été joint. Cliquez dedans et réessayez.',
    unanswered: 'La question sur cette fenêtre n’a pas reçu de réponse à temps, donc rien n’a été joint. Réessayez.',
    tooLong: 'L’Appshot a pris trop de temps, donc rien n’a été joint. Réessayez.',
    expired: 'Cette demande d’Appshot n’était plus valide, donc rien n’a été joint. Réessayez.',
    notAttached: 'Hermes a pris l’image, mais n’a pas pu la joindre à un brouillon. Réessayez.',
    helperUnavailable:
      'Le composant de Hermes qui prend les Appshots ne fonctionne pas, donc rien n’a été joint. Vérifiez son état dans les réglages Appshots et réessayez.',
    failureCode: code => `Code : ${code}`,
    textTooLate: 'Le texte de la fenêtre a pris trop de temps : seule l’image a été jointe.',
    textContextChanged: 'La connexion, l’agent ou le réglage des Appshots a changé avant que le texte de la fenêtre soit prêt : seule l’image a été jointe.',
    textNotAttached: 'Ce que Hermes a lu dans la fenêtre n’a pas pu être joint. L’image est jointe.',
    textIncomplete: 'Texte incomplet',
    textGaps: {
      truncated: characters =>
        `Cette fenêtre contient plus de texte que Hermes n’en joint : seuls les ${characters} premiers caractères sont inclus.`,
      partial: 'Une partie du texte de cette fenêtre n’a pas pu être lue : il peut en manquer.'
    },
    blackArea:
      'Une grande partie de cette image est noire. Si une vidéo était en cours de lecture, le site web en bloque peut-être les captures. L’Appshot a quand même été joint.',
    blockedWindow: 'Hermes ne capture jamais les invites de connexion, d’administrateur (UAC) et de sécurité. Rien n’a été joint.',
    protectedWindow: app => `${app} bloque les captures de sa propre fenêtre, donc rien n’a été joint.`,
    protectedHints: {
      signal: notice => `${notice} Pour les autoriser, désactivez « Sécurité de l'écran » dans la page Confidentialité des paramètres de Signal.`
    },
    notInFront: app =>
      `${app} n’était plus au premier plan après votre autorisation, donc rien n’a été capturé. Cliquez dans ${app} et réessayez le raccourci.`,
    appInfo: 'Infos de l’app',
    readingText: 'Lecture du texte de la fenêtre…',
    pictureUnavailable: 'Image non disponible',
    infoBadge: 'Infos',
    linkCount: (count, formatted) => (count <= 1 ? `${formatted} lien` : `${formatted} liens`),
    includesTip: parts => `Contient ${parts}`,
    appRow: 'Appli',
    removeApp: 'Retirer le nom de l’appli',
    includedParts: { text: 'le texte de la fenêtre', links: 'la destination des liens', url: 'l’adresse', title: 'le titre de la fenêtre' }
  },
  ru: {
    subtitle: 'Покажите Hermes окно, в котором вы работаете, одним быстрым нажатием.',
    unavailable: 'Appshots доступны только в настольном приложении Hermes.',
    explainerTitle: 'Больше, чем снимок экрана',
    explainerTitleMac: 'Прикрепите окно, в котором работаете',
    explainerLead: key =>
      `Нажмите обе клавиши ${key} одновременно, и Hermes прикрепит активное окно к черновику. Ничего не отправляется, пока вы сами не отправите.`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: 'Своё сочетание',
    customShortcutDesc:
      'Выберите поле с клавишами и нажмите нужное сочетание. В нём должна быть хотя бы одна модифицирующая клавиша, например Ctrl.',
    customShortcutLead: keys =>
      `Нажмите ${keys}, и Hermes прикрепит активное окно к черновику. Ничего не отправляется, пока вы сами не отправите.`,
    stillActive: keys => `По-прежнему действует: ${keys}.`,
    takenByHermes: use => `Hermes уже использует это сочетание для «${use}» — выберите другое.`,
    keyUnsupported: 'Hermes не может использовать эту клавишу в сочетании. Выберите другую.',
    altGrWarning:
      'На клавиатурах с клавишей AltGr, например немецких, это сочетание может вводить символ. Пока оно назначено для Appshot, этот символ нельзя ввести ни в одном приложении.',
    shiftWarning:
      'Это сочетание вводит символ, например заглавную букву. Пока оно назначено для Appshot, этот символ нельзя ввести ни в одном приложении.',
    windowsKey: 'Windows не может выделить Hermes сочетание с клавишей Windows. Выберите сочетание с Ctrl, Alt или Shift.',
    summary: {
      image: 'Сейчас Appshot — это только изображение, как обычный снимок экрана.',
      info: 'Помимо изображения Hermes узнаёт, какое приложение и какую страницу показывает окно.',
      full: 'Это гораздо больше, чем снимок экрана: Hermes читает весь текст окна, даже то, что видно только после прокрутки, и куда ведут его ссылки.'
    },
    parts: {
      image: 'Изображение окна',
      info: 'Название приложения, заголовок окна и веб-адрес',
      text: 'Текст окна, включая скрытое за пределами видимой области',
      links: 'Куда ведут ссылки'
    },
    partsShort: { image: 'Изображение', info: 'Приложение · заголовок · адрес', text: 'Текст', links: 'Ссылки' },
    pause: 'Приостановить анимацию',
    play: 'Запустить анимацию',
    mac: 'Текст окон на macOS появится позже.',
    frontTitle: 'Только активное окно',
    frontText:
      'Hermes снимает только активное окно, в котором вы нажали клавиши. Другие окна, приложения и вкладки браузера никогда не попадают в снимок.',
    neverTitle: 'Не читается даже в активном окне',
    never: ['Поля паролей', 'Текст в приложениях-менеджерах паролей', 'Запросы входа и прав администратора (UAC)'],
    secretsTitle: 'Ключи и токены скрываются',
    secretsText:
      'Ключи API, токены и пароли в тексте окна, заголовке и ссылках удаляются на вашем ПК, прежде чем что-либо будет отправлено. Само изображение не изменяется.',
    askFirst: 'Конфиденциальные приложения и сайты спрашивают заранее',
    askFirstText:
      'Мессенджеры и почтовые приложения, а также их сайты, спрашивают перед любым снимком, даже перед изображением. Приложения-менеджеры паролей и хранилища паролей, которые Hermes распознаёт в браузере, тоже спрашивают, и от них никогда не прикрепляется ничего, кроме изображения и названия приложения.',
    shortcut: 'Сочетание клавиш',
    capture: 'Снимок',
    level: 'Содержимое Appshot',
    levelDesc: 'Сколько Hermes читает из окна.',
    image: 'Только снимок',
    info: 'Снимок и сведения',
    full: 'Весь контекст',
    pictureOnly: 'Только изображение, как обычный снимок экрана.',
    metadata:
      'Изображение, а также название приложения, заголовок окна и в браузере веб-адрес. Hermes читает только строку заголовка и адресную строку.',
    content:
      'Всё, что Hermes может прочитать в окне: текст, включая сообщения за пределами видимой области, и куда ведут ссылки.',
    includes: 'Включает',
    after: 'После снимка',
    afterDesc: 'Выходит ли Hermes на передний план, когда Appshot уже в черновике.',
    shutterSound: 'Звук затвора',
    shutterSoundDesc: 'Короткий щелчок камеры, когда делается Appshot. Если звуки выключены, его тоже не будет.',
    forward: 'Показать Hermes',
    background: 'Остаться в фоне',
    destination: 'Куда прикрепить',
    auto: 'Автоматически',
    current: 'Текущий чат',
    new: 'Новый чат',
    timing: 'Автоматически выбирается последний чат, открытый за последние 60 секунд. Иначе создаётся новый черновик.',
    sensitive: 'Конфиденциальные приложения и сайты',
    ask: 'Эти приложения и сайты спрашивают перед любым снимком, даже перед изображением. Включите «Разрешать всегда», чтобы приложение или сайт больше не спрашивали: тогда прикрепляется не более чем снимок и название приложения, если вы не выберете больше. Приложения-менеджеры паролей и хранилища паролей, которые Hermes распознаёт в браузере, тоже спрашивают. Когда вы разрешите такое приложение всегда, оно появится здесь.',
    allow: 'Разрешать всегда',
    alwaysFor: app => `Разрешать всегда для ${app}`,
    scopeFor: app => `Что прикрепить: ${app}`,
    scopeMinimal: 'Снимок и название приложения',
    removeFor: app => `Удалить ${app}`,
    addApp: 'Добавить приложение или сайт',
    addLabel: 'Файл программы или сайт',
    addHint: 'Имя файла .exe приложения, как на вкладке «Подробности» диспетчера задач, или адрес сайта, например mail.example.com или example.com/mail.',
    invalid: 'Введите имя файла, оканчивающееся на .exe, например example.exe, или адрес сайта, например mail.example.com.',
    duplicate: app => `${app} уже в списке.`,
    addPasswordManager: 'Приложения-менеджеры паролей всегда спрашивают заранее. Когда вы разрешите одно из них всегда, оно появится здесь.',
    add: 'Добавить',
    reset: 'Сбросить список и разрешения',
    empty: 'В списке нет конфиденциальных приложений и сайтов. Приложения-менеджеры паролей по-прежнему спрашивают заранее, если вы не разрешили их всегда.',
    website: 'Сайт',
    passwordManagerRow: 'Менеджер паролей. Ничего, кроме снимка и названия приложения.',
    blocked: 'Защищённые приложения',
    blockedDesc:
      'Hermes никогда не прикрепляет текст, заголовки и адреса из приложений-менеджеров паролей и из хранилищ паролей, которые он распознаёт в браузере, даже после вашего разрешения. Запросы входа, прав администратора (UAC) и безопасности Windows никогда не снимаются, даже как изображение. Это нельзя изменить.',
    learnMore: 'Подробнее',
    learnMoreDesc: 'Как Hermes читает окно и скрывает секреты',
    learnRead:
      'Hermes читает текст окна через Windows UI Automation — дерево специальных возможностей, которым пользуются экранные дикторы. Он видит только то, что приложение туда передаёт, и только в активном окне.',
    learnSecrets:
      'Перед прикреплением Hermes скрывает всё, что похоже на пароль, ключ API, токен или закрытый ключ, в тексте окна, заголовке, адресе и ссылках. Это всегда происходит на вашем ПК и не отключается.',
    learnPicture:
      'Само изображение никогда не изменяется. Всё, что видно на экране, попадёт в него, поэтому проверьте его перед отправкой.',
    learnAdmin: 'Приложения, запущенные от имени администратора, дают только изображение.',
    learnSites:
      'Чтобы распознать конфиденциальный сайт, Hermes перед вопросом проверяет адрес в известных ему браузерах, даже в режиме «Только снимок». При этой проверке адрес не отправляется и не сохраняется. Если какой-либо сайт из списка ещё спрашивает, а адрес прочитать не удаётся, например когда сайт установлен как приложение, Hermes спрашивает каждый раз и предлагает только «Разрешить один раз». Если другой сайт из списка ограничен снимком и названием приложения, то и в этом случае прикрепляется не более этого. О хранилище паролей в браузере Hermes спрашивает, когда в заголовке вкладки указан известный ему менеджер паролей. Адрес он тоже учитывает, но только пока в списке есть сайт, который ещё спрашивает или для которого ограничено, что прикреплять. Хранилище, которое он так не распознал, снимается без этого вопроса.',
    consentTitle: app => `${app} отмечено как конфиденциальное`,
    consentScope: {
      image: 'Appshot сохранит только изображение этого окна.',
      minimal: 'Appshot сохранит только изображение этого окна и название приложения.'
    },
    consentChoice: {
      label: 'Что прикрепить',
      minimal: 'Только снимок и название приложения',
      info: 'Снимок, название приложения, заголовок окна и адрес',
      full: 'Всё: также заголовок окна, адрес, текст окна и ссылки',
      hiddenMessages: 'Может включать сообщения, которых сейчас не видно.',
      hiddenContent: 'Может включать содержимое, которого сейчас не видно.'
    },
    consentAsk: 'Всё равно сделать снимок?',
    unknownSiteTitle: 'Hermes не удалось проверить, какой это сайт',
    unknownSiteReason: app =>
      `Hermes не удалось прочитать адрес в этом окне ${app}, поэтому неизвестно, открыт ли в нём конфиденциальный сайт, например мессенджер или почта.`,
    passwordTitle: 'Похоже, это менеджер паролей',
    passwordReason: {
      image:
        'Его текст, заголовок и адрес никогда не прикрепляются, только изображение. Любой видимый в окне пароль окажется на изображении.',
      info:
        'Его текст, заголовок и адрес никогда не прикрепляются, только изображение и название приложения. Любой видимый в окне пароль окажется на изображении.',
      full:
        'Его текст, заголовок и адрес никогда не прикрепляются, только изображение и название приложения. Любой видимый в окне пароль окажется на изображении.'
    },
    passwordAsk: 'Всё равно прикрепить изображение?',
    once: 'Разрешить один раз',
    cancel: 'Отмена',
    remove: 'Удалить',
    links: 'Ссылки',
    hint:
      'Appshot — это больше, чем картинка: текст окна, приложение, заголовок и ссылки. Нажмите на Appshot, чтобы посмотреть или удалить их.',
    settings: 'Настройки Appshots',
    dismiss: 'Закрыть',
    attached: 'Вложено в черновик. Ничего не отправлено.',
    open: 'Открыть черновик',
    elevated: app => `${app} запущено от имени администратора, поэтому прикреплены только снимок и данные приложения.`,
    unidentified: 'Hermes не удалось определить окно, поэтому ничего не прикреплено. Повторите попытку.',
    noPicture: 'Hermes не получил изображение этого окна, поэтому ничего не прикреплено. Повторите попытку.',
    windowMoved: 'Окно изменилось или уже не было на переднем плане, когда Hermes собирался его снять, поэтому ничего не прикреплено. Щёлкните в нём и повторите попытку.',
    unanswered: 'На вопрос об этом окне не ответили вовремя, поэтому ничего не прикреплено. Повторите попытку.',
    tooLong: 'Appshot занял слишком много времени, поэтому ничего не прикреплено. Повторите попытку.',
    expired: 'Этот запрос Appshot уже недействителен, поэтому ничего не прикреплено. Повторите попытку.',
    notAttached: 'Hermes сделал снимок, но не смог прикрепить его к черновику. Повторите попытку.',
    helperUnavailable:
      'Компонент Hermes, который делает Appshot, не запущен, поэтому ничего не прикреплено. Проверьте его состояние в настройках Appshots и повторите попытку.',
    failureCode: code => `Код: ${code}`,
    textTooLate: 'Чтение текста окна заняло слишком много времени, поэтому прикреплён только снимок.',
    textContextChanged: 'Подключение, агент или настройка Appshot изменились до того, как текст окна был готов, поэтому прикреплён только снимок.',
    textNotAttached: 'Не удалось прикрепить то, что Hermes прочитал в окне. Снимок прикреплён.',
    textIncomplete: 'Текст неполный',
    textGaps: {
      truncated: characters =>
        `В этом окне больше текста, чем прикрепляет Hermes: включены только первые ${characters} символов.`,
      partial: 'Часть текста этого окна не удалось прочитать, поэтому что-то может отсутствовать.'
    },
    blackArea:
      'Большая часть этого изображения чёрная. Если воспроизводилось видео, возможно, сайт блокирует его снимки. Appshot всё равно прикреплён.',
    blockedWindow: 'Hermes никогда не снимает запросы входа, прав администратора (UAC) и безопасности. Ничего не прикреплено.',
    protectedWindow: app => `${app} блокирует снимки своего окна, поэтому ничего не прикреплено.`,
    protectedHints: {
      signal: notice => `${notice} Чтобы разрешить их, отключите «Защита экрана» в разделе «Конфиденциальность» настроек Signal.`
    },
    notInFront: app =>
      `После вашего разрешения ${app} уже не было на переднем плане, поэтому ничего не снято. Щёлкните в ${app} и нажмите сочетание клавиш ещё раз.`,
    appInfo: 'Данные приложения',
    readingText: 'Чтение текста окна…',
    pictureUnavailable: 'Изображение недоступно',
    infoBadge: 'Инфо',
    linkCount: (count, formatted) => `${formatted} ${RU_PLURAL(count, 'ссылка', 'ссылки', 'ссылок')}`,
    includesTip: parts => `Включает ${parts}`,
    appRow: 'Приложение',
    removeApp: 'Удалить название приложения',
    includedParts: { text: 'текст окна', links: 'адреса ссылок', url: 'адрес', title: 'заголовок окна' }
  },
  ja: {
    subtitle: '作業中のウィンドウを、キーを押すだけで Hermes に見せられます。',
    unavailable: 'Appshot は Hermes デスクトップアプリでのみ使えます。',
    explainerTitle: 'スクリーンショット以上のもの',
    explainerTitleMac: '作業中のウィンドウを添付',
    explainerLead: key =>
      `両方の ${key} キーを同時に押すと、Hermes が最前面のウィンドウを下書きに添付します。送信するまで何も送られません。`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: 'カスタムショートカット',
    customShortcutDesc:
      'キーの表示を選択してから、使いたいショートカットを押してください。Ctrl などの修飾キーが 1 つ以上必要です。',
    customShortcutLead: keys =>
      `${keys} を押すと、Hermes が最前面のウィンドウを下書きに添付します。送信するまで何も送られません。`,
    stillActive: keys => `現在も有効: ${keys}`,
    takenByHermes: use => `このショートカットは Hermes が「${use}」に使用しています。別のものを選んでください。`,
    keyUnsupported: 'このキーは Hermes のショートカットに使えません。別のキーを選んでください。',
    altGrWarning:
      'ドイツ語配列など AltGr キーのあるキーボードでは、この組み合わせで文字を入力することがあります。Appshot のショートカットにしている間は、どのアプリでもその文字を入力できません。',
    shiftWarning:
      'この組み合わせは大文字などの文字の入力に使われます。Appshot のショートカットにしている間は、どのアプリでもその文字を入力できません。',
    windowsKey: 'Windows では、Windows キーを含むショートカットを Hermes に割り当てられません。Ctrl、Alt、Shift のいずれかを使ってください。',
    summary: {
      image: '現在の設定では、Appshot は通常のスクリーンショットと同じく画像だけです。',
      info: '画像に加えて、ウィンドウがどのアプリのどのページかを読み取ります。',
      full: 'スクリーンショットを大きく超える情報です。スクロールしないと見えない部分も含めたウィンドウ内のすべてのテキストと、リンク先も読み取ります。'
    },
    parts: {
      image: 'ウィンドウの画像',
      info: 'アプリ名、ウィンドウのタイトル、Web アドレス',
      text: 'ウィンドウのテキスト（表示範囲外も含む）',
      links: 'リンク先'
    },
    partsShort: { image: '画像', info: 'アプリ・タイトル・アドレス', text: 'テキスト', links: 'リンク' },
    pause: 'アニメーションを一時停止',
    play: 'アニメーションを再生',
    mac: 'macOS のウィンドウテキストには後日対応します。',
    frontTitle: '最前面のウィンドウのみ',
    frontText:
      'Hermes が撮影するのは、キーを押したときの最前面のウィンドウだけです。他のウィンドウ、アプリ、ブラウザーのタブは含まれません。',
    neverTitle: '最前面でも読み取らないもの',
    never: ['パスワード欄', 'パスワードマネージャーアプリのテキスト', 'サインインと管理者（UAC）の確認画面'],
    secretsTitle: 'キーとトークンは隠されます',
    secretsText:
      'ウィンドウのテキスト、タイトル、リンクに含まれる API キー、トークン、パスワードは、何かを送信する前にこの PC 上で削除されます。画像自体は加工されません。',
    askFirst: '機密アプリとサイトは事前に確認します',
    askFirstText:
      'メッセージアプリとメールアプリ（ブラウザーで開く Web 版を含む）では、画像も含めて何かを撮影する前に確認します。パスワードマネージャーアプリと、Hermes がブラウザーで認識したボールトでも確認し、画像とアプリ名以外が添付されることはありません。',
    shortcut: 'ショートカット',
    capture: '撮影',
    level: 'Appshot に含める内容',
    levelDesc: 'Hermes がウィンドウから読み取る範囲です。',
    image: '画像のみ',
    info: '画像とアプリ情報',
    full: 'すべての情報',
    pictureOnly: '通常のスクリーンショットと同じく、画像のみです。',
    metadata:
      '画像に加えて、アプリ名、ウィンドウのタイトル、ブラウザーでは Web アドレス。読み取るのはタイトルバーとアドレスバーだけです。',
    content: 'Hermes がウィンドウから読み取れるすべて：表示範囲外のメッセージも含むテキストと、リンク先。',
    includes: '含まれるもの',
    after: '撮影後',
    afterDesc: 'Appshot が下書きに入った後、Hermes を前面に表示するかどうか。',
    shutterSound: 'シャッター音',
    shutterSoundDesc: 'Appshot を撮るときに短いカメラのシャッター音を鳴らします。サウンドをミュートすると、この音も鳴りません。',
    forward: 'Hermes を前面に表示',
    background: 'バックグラウンドのまま',
    destination: '添付先',
    auto: '自動',
    current: '現在のチャット',
    new: '新規チャット',
    timing: '自動では過去60秒間に最後に使ったチャットを選びます。なければ新しい下書きを作成します。',
    sensitive: '機密アプリとサイト',
    ask: 'これらのアプリと Web サイトでは、画像も含めて何かを撮影する前に確認します。「常に許可」をオンにすると、その項目では確認しません。その場合、ほかを選ばない限り、添付されるのはスクリーンショットとアプリ名までです。パスワードマネージャーアプリと、Hermes がブラウザーで認識したボールトでも確認します。「常に許可」にしたパスワードマネージャーアプリは、ここに表示されます。',
    allow: '常に許可',
    alwaysFor: app => `${app} を常に許可`,
    scopeFor: app => `${app} で添付する内容`,
    scopeMinimal: 'スクリーンショットとアプリ名',
    removeFor: app => `${app} を削除`,
    addApp: 'アプリまたは Web サイトを追加',
    addLabel: 'プログラムのファイル名または Web サイト',
    addHint: 'アプリの .exe ファイル名（タスク マネージャーの「詳細」タブで確認できます）、または Web サイトのアドレス（例: mail.example.com、example.com/mail）です。',
    invalid: '.exe で終わるファイル名（例: example.exe）か、Web サイトのアドレス（例: mail.example.com）を入力してください。',
    duplicate: app => `${app} はすでにリストにあります。`,
    addPasswordManager: 'パスワードマネージャーアプリは必ず事前に確認します。「常に許可」にすると、ここに表示されます。',
    add: '追加',
    reset: 'リストと許可をリセット',
    empty: 'リストに機密アプリや Web サイトはありません。パスワードマネージャーアプリは、「常に許可」にしない限り、引き続き事前に確認します。',
    website: 'Web サイト',
    passwordManagerRow: 'パスワードマネージャー。スクリーンショットとアプリ名以外は添付されません。',
    blocked: '保護されたアプリ',
    blockedDesc:
      'パスワードマネージャーアプリと、Hermes がブラウザーで認識したボールトのテキスト、タイトル、アドレスは、許可した後でも添付しません。Windows のサインイン・管理者（UAC）・セキュリティの確認画面は、画像も含めて一切撮影しません。この設定は変更できません。',
    learnMore: '詳細',
    learnMoreDesc: 'Hermes がウィンドウを読み取り、機密情報を隠すしくみ',
    learnRead:
      'Hermes は Windows UI Automation（スクリーンリーダーが使うアクセシビリティツリー）でウィンドウのテキストを読み取ります。読めるのはアプリがそこに公開している内容だけで、対象は最前面のウィンドウのみです。',
    learnSecrets:
      '添付する前に、テキスト、タイトル、アドレス、リンクに含まれるパスワード、API キー、トークン、秘密鍵らしき文字列を隠します。この処理は常に PC 上で行われ、オフにはできません。',
    learnPicture:
      '画像自体は加工されません。画面に表示されているものはすべて画像に含まれるため、送信前に確認してください。',
    learnAdmin: '管理者として実行中のアプリからは画像のみ取得します。',
    learnSites:
      '機密の Web サイトを見分けるため、Hermes は確認の前に、対応しているブラウザーのアドレスを調べます（「画像のみ」でも同様）。この照合でアドレスが送信されたり保存されたりすることはありません。リスト内にまだ確認する Web サイトがあり、アドレスを読み取れない場合（Web サイトをアプリとしてインストールしている場合など）は、毎回確認し、選べる許可は「今回のみ許可」だけです。リスト内の別の Web サイトがスクリーンショットとアプリ名だけに制限されている場合は、このときもそれ以外は添付されません。ブラウザーで開いたパスワードマネージャーのボールトについては、タブのタイトルに Hermes が知っているパスワードマネージャーの名前があれば確認します。アドレスでも判断しますが、リスト内に、まだ確認する Web サイトか、添付する内容が制限された Web サイトがある間だけです。この方法で認識できないボールトは、この確認なしで撮影されます。',
    consentTitle: app => `${app} は機密アプリに指定されています`,
    consentScope: {
      image: 'Appshot はこのウィンドウの画像だけを撮影します。',
      minimal: 'Appshot はこのウィンドウの画像とアプリ名だけを取得します。'
    },
    consentChoice: {
      label: '添付する内容',
      minimal: 'スクリーンショットとアプリ名のみ',
      info: 'スクリーンショット、アプリ名、ウィンドウのタイトル、アドレス',
      full: 'すべて: ウィンドウのタイトル、アドレス、テキスト、リンクも含む',
      hiddenMessages: '今は表示されていないメッセージが含まれることもあります。',
      hiddenContent: '今は表示されていない内容が含まれることもあります。'
    },
    consentAsk: 'それでも撮影しますか？',
    unknownSiteTitle: 'どの Web サイトか確認できませんでした',
    unknownSiteReason: app =>
      `この ${app} ウィンドウのアドレスを読み取れなかったため、メッセージやメールなどの機密サイトが表示されているかどうかを判断できません。`,
    passwordTitle: 'パスワードマネージャーのようです',
    passwordReason: {
      image:
        'テキスト、タイトル、アドレスが添付されることはなく、添付されるのは画像だけです。ウィンドウに表示されているパスワードはすべて画像に写ります。',
      info:
        'テキスト、タイトル、アドレスが添付されることはなく、添付されるのは画像とアプリ名だけです。ウィンドウに表示されているパスワードはすべて画像に写ります。',
      full:
        'テキスト、タイトル、アドレスが添付されることはなく、添付されるのは画像とアプリ名だけです。ウィンドウに表示されているパスワードはすべて画像に写ります。'
    },
    passwordAsk: 'それでも画像を添付しますか？',
    once: '今回のみ許可',
    cancel: 'キャンセル',
    remove: '削除',
    links: 'リンク',
    hint:
      'Appshot には画像以外の情報も含まれます：ウィンドウのテキスト、アプリ、タイトル、リンク。Appshot をクリックすると、確認や削除ができます。',
    settings: 'Appshot 設定',
    dismiss: '閉じる',
    attached: '下書きに添付しました。送信はしていません。',
    open: '下書きを開く',
    elevated: app => `${app} は管理者として実行されているため、画像とアプリ情報だけを添付しました。`,
    unidentified: 'ウィンドウを特定できなかったため、何も添付されていません。もう一度お試しください。',
    noPicture: 'このウィンドウの画像を取得できなかったため、何も添付されていません。もう一度お試しください。',
    windowMoved: '撮影しようとしたときにウィンドウが変わっていたか、最前面になかったため、何も添付されていません。ウィンドウをクリックしてから、もう一度お試しください。',
    unanswered: 'このウィンドウについての確認に時間内に回答がなかったため、何も添付されていません。もう一度お試しください。',
    tooLong: 'Appshot に時間がかかりすぎたため、何も添付されていません。もう一度お試しください。',
    expired: 'この Appshot の要求は無効になっていたため、何も添付されていません。もう一度お試しください。',
    notAttached: '画像は撮影しましたが、下書きに添付できませんでした。もう一度お試しください。',
    helperUnavailable:
      'Appshot を撮影する Hermes のコンポーネントが動作していないため、何も添付されていません。Appshot の設定で状態を確認してから、もう一度お試しください。',
    failureCode: code => `コード: ${code}`,
    textTooLate: 'ウィンドウのテキストに時間がかかりすぎたため、画像だけを添付しました。',
    textContextChanged: 'ウィンドウのテキストの準備ができる前に、接続、エージェント、または Appshot の設定が変わったため、画像だけを添付しました。',
    textNotAttached: 'ウィンドウから読み取った内容を添付できませんでした。画像は添付されています。',
    textIncomplete: 'テキストは不完全',
    textGaps: {
      truncated: characters =>
        `このウィンドウのテキストは Hermes が添付できる量を超えているため、最初の ${characters} 文字だけが含まれています。`,
      partial: 'このウィンドウのテキストの一部を読み取れなかったため、抜けている部分がある可能性があります。'
    },
    blackArea:
      'この画像の大部分が黒くなっています。動画を再生していた場合は、ウェブサイトがそのスクリーンショットをブロックしている可能性があります。Appshot はそのまま添付されています。',
    blockedWindow: 'Hermes はサインイン、管理者（UAC）、セキュリティの確認画面を撮影しません。何も添付されていません。',
    protectedWindow: app => `${app} が自身のウィンドウのスクリーンショットをブロックしているため、何も添付されていません。`,
    protectedHints: {
      signal: notice => `${notice}許可するには、Signal の設定の「プライバシー」で「画面のセキュリティ」をオフにしてください。`
    },
    notInFront: app =>
      `許可した後、${app} が最前面になかったため、何も取り込まれませんでした。${app} をクリックしてから、もう一度ショートカットを押してください。`,
    appInfo: 'アプリ情報',
    readingText: 'ウィンドウのテキストを読み取り中…',
    pictureUnavailable: '画像は利用できません',
    infoBadge: '情報',
    linkCount: (_count, formatted) => `リンク ${formatted} 件`,
    includesTip: parts => `${parts}を含みます`,
    appRow: 'アプリ',
    removeApp: 'アプリ名を削除',
    includedParts: { text: 'ウィンドウのテキスト', links: 'リンク先', url: 'アドレス', title: 'ウィンドウのタイトル' }
  },
  zh: {
    subtitle: '按一下快捷键，就能把正在使用的窗口交给 Hermes。',
    unavailable: 'Appshot 仅在 Hermes 桌面应用中可用。',
    explainerTitle: '不只是截图',
    explainerTitleMac: '附加你正在使用的窗口',
    explainerLead: key => `同时按下两个 ${key} 键，Hermes 会把最前面的窗口附加到草稿。在你发送之前，不会发送任何内容。`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: '自定义快捷键',
    customShortcutDesc:
      '点击按键显示处，然后按下你想用的快捷键。至少需要一个修饰键，例如 Ctrl。',
    customShortcutLead: keys =>
      `按下 ${keys}，Hermes 会把最前面的窗口附加到草稿。在你发送之前，不会发送任何内容。`,
    stillActive: keys => `仍然有效：${keys}。`,
    takenByHermes: use => `Hermes 已将此快捷键用于“${use}”，请换一个。`,
    keyUnsupported: 'Hermes 无法在快捷键中使用此按键，请换一个。',
    altGrWarning:
      '在带有 AltGr 键的键盘（例如德语键盘）上，此组合可能用于输入字符。将它用作 Appshot 快捷键期间，你无法在任何应用中输入该字符。',
    shiftWarning:
      '此组合用于输入字符，例如大写字母。将它用作 Appshot 快捷键期间，你无法在任何应用中输入该字符。',
    windowsKey: 'Windows 无法为 Hermes 分配包含 Windows 键的快捷键。请选择使用 Ctrl、Alt 或 Shift 的快捷键。',
    summary: {
      image: '当前设置下，Appshot 只是图片，和普通截图一样。',
      info: '除了图片，Hermes 还会读取窗口显示的是哪个应用和哪个页面。',
      full: '这远超普通截图：Hermes 还会读取窗口中的全部文本，包括需要滚动才能看到的部分，以及链接指向的地址。'
    },
    parts: {
      image: '窗口图片',
      info: '应用名称、窗口标题和网址',
      text: '窗口文本，包括可视区域之外的内容',
      links: '链接指向的地址'
    },
    partsShort: { image: '图片', info: '应用 · 标题 · 地址', text: '文本', links: '链接' },
    pause: '暂停动画',
    play: '播放动画',
    mac: 'macOS 窗口文本功能稍后推出。',
    frontTitle: '仅最前面的窗口',
    frontText: 'Hermes 只截取你按下快捷键时最前面的那个窗口。其他窗口、应用和浏览器标签页都不会包含在内。',
    neverTitle: '即使在最前面也不读取',
    never: ['密码字段', '密码管理器应用中的文本', '登录和管理员提示（UAC）'],
    secretsTitle: '密钥和令牌会被隐藏',
    secretsText:
      '在发送任何内容之前，窗口文本、标题和链接中的 API 密钥、令牌和密码会在你的电脑上被移除。图片本身不会被修改。',
    askFirst: '敏感应用和网站会先询问',
    askFirstText:
      '聊天和邮件应用（包括它们的网页版）在截取任何内容之前都会先询问，包括图片。密码管理器应用，以及 Hermes 在浏览器中识别出的密码保险库，也会先询问，并且最多只附加图片和应用名称。',
    shortcut: '快捷键',
    capture: '截取',
    level: 'Appshot 包含的内容',
    levelDesc: 'Hermes 从窗口读取多少内容。',
    image: '仅截图',
    info: '截图和应用信息',
    full: '完整上下文',
    pictureOnly: '仅图片，和普通截图一样。',
    metadata: '图片，外加应用名称、窗口标题，以及浏览器中的网址。Hermes 只读取标题栏和地址栏。',
    content: 'Hermes 能在窗口中读取的一切：文本（包括可视区域外的消息）以及链接指向的地址。',
    includes: '包含',
    after: '截图后',
    afterDesc: 'Appshot 放入草稿后，是否将 Hermes 置于前台。',
    shutterSound: '快门声',
    shutterSoundDesc: '截取 Appshot 时播放一声短促的相机快门声。静音后也不会播放。',
    forward: '将 Hermes 置于前台',
    background: '留在后台',
    destination: '目标',
    auto: '自动',
    current: '当前聊天',
    new: '新建聊天',
    timing: '自动选择过去 60 秒内最近使用的聊天，否则创建新草稿。',
    sensitive: '敏感应用和网站',
    ask: '这些应用和网站在截取任何内容之前都会先询问，包括图片。开启“始终允许”后，该项不再询问，并且最多只附加截图和应用名称，除非你选择更多。密码管理器应用，以及 Hermes 在浏览器中识别出的密码保险库，也会先询问。始终允许某个密码管理器应用后，它会列在这里。',
    allow: '始终允许',
    alwaysFor: app => `始终允许 ${app}`,
    scopeFor: app => `${app} 的附加内容`,
    scopeMinimal: '截图和应用名称',
    removeFor: app => `移除 ${app}`,
    addApp: '添加应用或网站',
    addLabel: '程序文件名或网站',
    addHint: '应用的 .exe 文件名（可在任务管理器的“详细信息”中找到），或网站地址，例如 mail.example.com 或 example.com/mail。',
    invalid: '请输入以 .exe 结尾的文件名（例如 example.exe），或网站地址（例如 mail.example.com）。',
    duplicate: app => `${app} 已在列表中。`,
    addPasswordManager: '密码管理器应用始终会先询问。将其设为始终允许后，会列在这里。',
    add: '添加',
    reset: '重置列表和权限',
    empty: '列表中没有敏感应用或网站。密码管理器应用仍会先询问，除非你始终允许它们。',
    website: '网站',
    passwordManagerRow: '密码管理器。最多只附加截图和应用名称。',
    blocked: '受保护的应用',
    blockedDesc:
      '对于密码管理器应用，以及在浏览器中识别出的密码保险库，Hermes 从不附加其中的文本、标题或地址，即使你已允许。Windows 登录、管理员（UAC）和安全提示从不截取，连图片也不会。此设置无法更改。',
    learnMore: '了解更多',
    learnMoreDesc: 'Hermes 如何读取窗口并隐藏机密',
    learnRead:
      'Hermes 通过 Windows UI Automation（屏幕阅读器使用的无障碍树）读取窗口文本。它只能看到应用在其中公开的内容，并且只针对最前面的窗口。',
    learnSecrets:
      '附加之前，Hermes 会在窗口文本、标题、地址和链接中隐藏看起来像密码、API 密钥、令牌或私钥的内容。此过程始终在你的电脑上进行，无法关闭。',
    learnPicture: '图片本身不会被修改。屏幕上可见的内容都会出现在图片中，请在发送前检查。',
    learnAdmin: '以管理员身份运行的应用只提供图片。',
    learnSites:
      '为了识别敏感网站，Hermes 会在询问前检查它所识别的浏览器中的地址，即使选择了“仅截图”也是如此。这项检查不会发送或保存地址。如果列表中仍有需要询问的网站，而 Hermes 无法读取地址（例如网站已安装为应用），它每次都会询问，并且只提供“允许一次”。如果列表中另一个网站仅限附加截图和应用名称，此时也不会附加更多内容。对于浏览器中的密码保险库，当标签页标题中出现 Hermes 已知的密码管理器名称时，它会先询问。它也会根据地址判断，但仅限于列表中还有网站需要询问，或还有网站限制了附加内容的时候。未能以这种方式识别的保险库会直接截取，不会有这项询问。',
    consentTitle: app => `${app} 已被标记为敏感应用`,
    consentScope: {
      image: 'Appshot 只会截取此窗口的图片。',
      minimal: 'Appshot 只会获取此窗口的图片和应用名称。'
    },
    consentChoice: {
      label: '附加内容',
      minimal: '仅截图和应用名称',
      info: '截图、应用名称、窗口标题和地址',
      full: '全部：还包括窗口标题、地址、窗口文本和链接',
      hiddenMessages: '可能包含当前看不到的消息。',
      hiddenContent: '可能包含当前看不到的内容。'
    },
    consentAsk: '仍要截取吗？',
    unknownSiteTitle: 'Hermes 无法确认这是哪个网站',
    unknownSiteReason: app =>
      `Hermes 无法读取此 ${app} 窗口中的地址，因此无法判断其中是否显示聊天或邮件等敏感网站。`,
    passwordTitle: '这看起来像密码管理器',
    passwordReason: {
      image:
        '其中的文本、标题和地址绝不会被附加，只会附加图片。窗口中可见的任何密码都会出现在图片里。',
      info:
        '其中的文本、标题和地址绝不会被附加，只会附加图片和应用名称。窗口中可见的任何密码都会出现在图片里。',
      full:
        '其中的文本、标题和地址绝不会被附加，只会附加图片和应用名称。窗口中可见的任何密码都会出现在图片里。'
    },
    passwordAsk: '仍要附加图片吗？',
    once: '允许一次',
    cancel: '取消',
    remove: '移除',
    links: '链接',
    hint:
      'Appshot 不只是图片：还包括窗口文本、应用、标题和链接。点击 Appshot 即可查看或移除。',
    settings: 'Appshot 设置',
    dismiss: '关闭',
    attached: '已附加到草稿，尚未发送。',
    open: '打开草稿',
    elevated: app => `${app} 以管理员身份运行，因此只附加了图片和应用信息。`,
    unidentified: 'Hermes 无法识别该窗口，因此未附加任何内容。请重试。',
    noPicture: 'Hermes 未能获得该窗口的图片，因此未附加任何内容。请重试。',
    windowMoved: 'Hermes 准备截取时，窗口已发生变化或已不在最前面，因此未附加任何内容。请点击该窗口，然后重试。',
    unanswered: '关于此窗口的询问未及时得到回答，因此未附加任何内容。请重试。',
    tooLong: '此次 Appshot 耗时过长，因此未附加任何内容。请重试。',
    expired: '此 Appshot 请求已失效，因此未附加任何内容。请重试。',
    notAttached: 'Hermes 已截取图片，但无法将其附加到草稿。请重试。',
    helperUnavailable:
      'Hermes 的 Appshot 辅助程序未在运行，因此未附加任何内容。请在 Appshot 设置中查看其状态，然后重试。',
    failureCode: code => `代码：${code}`,
    textTooLate: '窗口文本耗时过长，因此只附加了图片。',
    textContextChanged: '窗口文本准备好之前，连接、智能体或 Appshot 设置发生了变化，因此只附加了图片。',
    textNotAttached: '无法附加 Hermes 从窗口读取的内容。图片已附加。',
    textIncomplete: '文本不完整',
    textGaps: {
      truncated: characters =>
        `此窗口的文本超出了 Hermes 可附加的量：仅包含前 ${characters} 个字符。`,
      partial: '此窗口的部分文本无法读取，因此可能缺少一些内容。'
    },
    blackArea:
      '这张图片有很大一部分是黑色的。如果当时正在播放视频，网站可能阻止了对该视频截图。Appshot 仍已附加。',
    blockedWindow: 'Hermes 从不截取登录、管理员（UAC）和安全提示。未附加任何内容。',
    protectedWindow: app => `${app} 阻止对其窗口截图，因此未附加任何内容。`,
    protectedHints: {
      signal: notice => `${notice}若要允许，请在 Signal 设置的“隐私”中关闭“屏幕安全”。`
    },
    notInFront: app => `你允许后，${app} 已不在最前面，因此未截取任何内容。请点击 ${app}，然后再次使用快捷键。`,
    appInfo: '应用信息',
    readingText: '正在读取窗口文本…',
    pictureUnavailable: '图片不可用',
    infoBadge: '信息',
    linkCount: (_count, formatted) => `${formatted} 个链接`,
    includesTip: parts => `包含${parts}`,
    appRow: '应用',
    removeApp: '移除应用名称',
    includedParts: { text: '窗口文本', links: '链接目标', url: '地址', title: '窗口标题' }
  },
  'zh-hant': {
    subtitle: '按一下快速鍵，就能把正在使用的視窗交給 Hermes。',
    unavailable: 'Appshot 僅能在 Hermes 桌面應用程式中使用。',
    explainerTitle: '不只是截圖',
    explainerTitleMac: '附加你正在使用的視窗',
    explainerLead: key => `同時按下兩個 ${key} 鍵，Hermes 會把最前方的視窗附加到草稿。在你傳送之前，不會傳送任何內容。`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: '自訂快速鍵',
    customShortcutDesc:
      '點一下按鍵顯示處，然後按下你想用的快速鍵。至少需要一個修飾鍵，例如 Ctrl。',
    customShortcutLead: keys =>
      `按下 ${keys}，Hermes 會把最前方的視窗附加到草稿。在你傳送之前，不會傳送任何內容。`,
    stillActive: keys => `仍然有效：${keys}。`,
    takenByHermes: use => `Hermes 已將此快速鍵用於「${use}」，請換一個。`,
    keyUnsupported: 'Hermes 無法在快速鍵中使用此按鍵，請換一個。',
    altGrWarning:
      '在有 AltGr 鍵的鍵盤（例如德文鍵盤）上，此組合可能用來輸入字元。將它用作 Appshot 快速鍵期間，你無法在任何應用程式中輸入該字元。',
    shiftWarning:
      '此組合用來輸入字元，例如大寫字母。將它用作 Appshot 快速鍵期間，你無法在任何應用程式中輸入該字元。',
    windowsKey: 'Windows 無法為 Hermes 指派包含 Windows 鍵的快速鍵。請選擇使用 Ctrl、Alt 或 Shift 的快速鍵。',
    summary: {
      image: '目前的設定下，Appshot 只有圖片，和一般截圖相同。',
      info: '除了圖片，Hermes 也會讀取視窗顯示的是哪個應用程式和哪個頁面。',
      full: '這遠超過一般截圖：Hermes 也會讀取視窗中的所有文字，包括需要捲動才看得到的部分，以及連結指向的網址。'
    },
    parts: {
      image: '視窗圖片',
      info: '應用程式名稱、視窗標題和網址',
      text: '視窗文字，包括可見區域外的內容',
      links: '連結指向的網址'
    },
    partsShort: { image: '圖片', info: '應用程式 · 標題 · 網址', text: '文字', links: '連結' },
    pause: '暫停動畫',
    play: '播放動畫',
    mac: 'macOS 視窗文字功能稍後推出。',
    frontTitle: '僅限最前方的視窗',
    frontText: 'Hermes 只擷取你按下快速鍵時最前方的那個視窗。其他視窗、應用程式和瀏覽器分頁都不會包含在內。',
    neverTitle: '即使在最前方也不讀取',
    never: ['密碼欄位', '密碼管理應用程式中的文字', '登入和系統管理員提示（UAC）'],
    secretsTitle: '金鑰和權杖會被隱藏',
    secretsText:
      '在傳送任何內容之前，視窗文字、標題和連結中的 API 金鑰、權杖和密碼會在你的電腦上被移除。圖片本身不會被修改。',
    askFirst: '敏感應用程式和網站會先詢問',
    askFirstText:
      '通訊和電子郵件應用程式（包括它們的網頁版）在擷取任何內容前都會先詢問，包括圖片。密碼管理應用程式，以及 Hermes 在瀏覽器中辨識出的密碼保險庫，也會先詢問，而且最多只附加圖片和應用程式名稱。',
    shortcut: '快速鍵',
    capture: '擷取',
    level: 'Appshot 包含的內容',
    levelDesc: 'Hermes 從視窗讀取多少內容。',
    image: '僅截圖',
    info: '截圖和應用程式資訊',
    full: '完整情境',
    pictureOnly: '只有圖片，和一般截圖相同。',
    metadata: '圖片，加上應用程式名稱、視窗標題，以及瀏覽器中的網址。Hermes 只讀取標題列和網址列。',
    content: 'Hermes 能在視窗中讀取的一切：文字（包括可見區域外的訊息）以及連結指向的網址。',
    includes: '包含',
    after: '截圖後',
    afterDesc: 'Appshot 放入草稿後，是否將 Hermes 移至前景。',
    shutterSound: '快門聲',
    shutterSoundDesc: '擷取 Appshot 時播放一聲短促的相機快門聲。靜音後也不會播放。',
    forward: '將 Hermes 移至前景',
    background: '留在背景',
    destination: '目的地',
    auto: '自動',
    current: '目前的聊天',
    new: '新增聊天',
    timing: '自動選擇過去 60 秒內最近使用的聊天，否則建立新草稿。',
    sensitive: '敏感應用程式和網站',
    ask: '這些應用程式和網站在擷取任何內容前都會先詢問，包括圖片。開啟「一律允許」後，該項目就不再詢問，而且最多只附加截圖和應用程式名稱，除非你選擇更多。密碼管理應用程式，以及 Hermes 在瀏覽器中辨識出的密碼保險庫，也會先詢問。一律允許某個密碼管理應用程式後，它會列在這裡。',
    allow: '一律允許',
    alwaysFor: app => `一律允許 ${app}`,
    scopeFor: app => `${app} 的附加內容`,
    scopeMinimal: '截圖和應用程式名稱',
    removeFor: app => `移除 ${app}`,
    addApp: '新增應用程式或網站',
    addLabel: '程式檔名或網站',
    addHint: '應用程式的 .exe 檔名（可在工作管理員的「詳細資料」中找到），或網站網址，例如 mail.example.com 或 example.com/mail。',
    invalid: '請輸入以 .exe 結尾的檔名（例如 example.exe），或網站網址（例如 mail.example.com）。',
    duplicate: app => `${app} 已在清單中。`,
    addPasswordManager: '密碼管理應用程式一律會先詢問。將其設為一律允許後，會列在這裡。',
    add: '新增',
    reset: '重設清單和權限',
    empty: '清單中沒有敏感應用程式或網站。密碼管理應用程式仍會先詢問，除非你一律允許它們。',
    website: '網站',
    passwordManagerRow: '密碼管理工具。最多只附加截圖和應用程式名稱。',
    blocked: '受保護的應用程式',
    blockedDesc:
      '對於密碼管理應用程式，以及在瀏覽器中辨識出的密碼保險庫，Hermes 從不附加其中的文字、標題或網址，即使你已允許。Windows 登入、系統管理員（UAC）和安全性提示一律不擷取，連圖片也不會。此設定無法變更。',
    learnMore: '深入了解',
    learnMoreDesc: 'Hermes 如何讀取視窗並隱藏機密',
    learnRead:
      'Hermes 透過 Windows UI Automation（螢幕閱讀器使用的協助工具樹狀結構）讀取視窗文字。它只看得到應用程式在其中公開的內容，而且只針對最前方的視窗。',
    learnSecrets:
      '附加之前，Hermes 會在視窗文字、標題、網址和連結中隱藏看似密碼、API 金鑰、權杖或私密金鑰的內容。這項處理一律在你的電腦上進行，無法關閉。',
    learnPicture: '圖片本身不會被修改。螢幕上可見的內容都會出現在圖片中，請在傳送前檢查。',
    learnAdmin: '以系統管理員身分執行的應用程式只提供圖片。',
    learnSites:
      '為了辨識敏感網站，Hermes 會在詢問前檢查它所認得的瀏覽器中的網址，即使選擇「僅截圖」也一樣。這項檢查不會傳送或儲存網址。如果清單中仍有需要詢問的網站，而 Hermes 無法讀取網址（例如網站已安裝為應用程式），它每次都會詢問，而且只提供「允許一次」。如果清單中另一個網站僅限附加截圖和應用程式名稱，此時也不會附加更多內容。對於瀏覽器中的密碼保險庫，當分頁標題中出現 Hermes 已知的密碼管理工具名稱時，它會先詢問。它也會根據網址判斷，但僅限於清單中還有網站需要詢問，或還有網站限制了附加內容的時候。未能以這種方式辨識的保險庫會直接擷取，不會有這項詢問。',
    consentTitle: app => `${app} 已標記為敏感應用程式`,
    consentScope: {
      image: 'Appshot 只會擷取此視窗的圖片。',
      minimal: 'Appshot 只會取得此視窗的圖片和應用程式名稱。'
    },
    consentChoice: {
      label: '附加內容',
      minimal: '僅截圖和應用程式名稱',
      info: '截圖、應用程式名稱、視窗標題和網址',
      full: '全部：還包括視窗標題、網址、視窗文字和連結',
      hiddenMessages: '可能包含目前看不到的訊息。',
      hiddenContent: '可能包含目前看不到的內容。'
    },
    consentAsk: '仍要擷取嗎？',
    unknownSiteTitle: 'Hermes 無法確認這是哪個網站',
    unknownSiteReason: app =>
      `Hermes 無法讀取此 ${app} 視窗中的網址，因此無法判斷其中是否顯示通訊或電子郵件等敏感網站。`,
    passwordTitle: '這看起來像密碼管理工具',
    passwordReason: {
      image:
        '其中的文字、標題和網址絕不會被附加，只會附加圖片。視窗中看得到的任何密碼都會出現在圖片裡。',
      info:
        '其中的文字、標題和網址絕不會被附加，只會附加圖片和應用程式名稱。視窗中看得到的任何密碼都會出現在圖片裡。',
      full:
        '其中的文字、標題和網址絕不會被附加，只會附加圖片和應用程式名稱。視窗中看得到的任何密碼都會出現在圖片裡。'
    },
    passwordAsk: '仍要附加圖片嗎？',
    once: '允許一次',
    cancel: '取消',
    remove: '移除',
    links: '連結',
    hint:
      'Appshot 不只是圖片：還包括視窗文字、應用程式、標題和連結。點按 Appshot 即可查看或移除。',
    settings: 'Appshot 設定',
    dismiss: '關閉',
    attached: '已附加到草稿，尚未傳送。',
    open: '開啟草稿',
    elevated: app => `${app} 以系統管理員身分執行，因此只附加了圖片和應用程式資訊。`,
    unidentified: 'Hermes 無法識別該視窗，因此未附加任何內容。請重試。',
    noPicture: 'Hermes 未能取得該視窗的圖片，因此未附加任何內容。請重試。',
    windowMoved: 'Hermes 準備擷取時，視窗已變更或已不在最前方，因此未附加任何內容。請點一下該視窗，然後重試。',
    unanswered: '關於此視窗的詢問未及時得到回答，因此未附加任何內容。請重試。',
    tooLong: '此次 Appshot 耗時過長，因此未附加任何內容。請重試。',
    expired: '此 Appshot 要求已失效，因此未附加任何內容。請重試。',
    notAttached: 'Hermes 已擷取圖片，但無法將其附加到草稿。請重試。',
    helperUnavailable:
      'Hermes 的 Appshot 輔助程式未在執行，因此未附加任何內容。請在 Appshot 設定中查看其狀態，然後重試。',
    failureCode: code => `代碼：${code}`,
    textTooLate: '視窗文字耗時過長，因此只附加了圖片。',
    textContextChanged: '視窗文字準備好之前，連線、代理或 Appshot 設定已變更，因此只附加了圖片。',
    textNotAttached: '無法附加 Hermes 從視窗讀取的內容。圖片已附加。',
    textIncomplete: '文字不完整',
    textGaps: {
      truncated: characters =>
        `此視窗的文字超出 Hermes 可附加的量：僅包含前 ${characters} 個字元。`,
      partial: '此視窗的部分文字無法讀取，因此可能缺少一些內容。'
    },
    blackArea:
      '這張圖片有很大一部分是黑色的。如果當時正在播放影片，網站可能封鎖了該影片的截圖。Appshot 仍已附加。',
    blockedWindow: 'Hermes 從不擷取登入、系統管理員（UAC）和安全性提示。未附加任何內容。',
    protectedWindow: app => `${app} 封鎖了對其視窗的截圖，因此未附加任何內容。`,
    protectedHints: {
      signal: notice => `${notice}若要允許，請在 Signal 設定的「隱私權」中關閉「畫面安全性」。`
    },
    notInFront: app => `你允許後，${app} 已不在最前方，因此未擷取任何內容。請點一下 ${app}，然後再次使用快速鍵。`,
    appInfo: '應用程式資訊',
    readingText: '正在讀取視窗文字…',
    pictureUnavailable: '圖片無法使用',
    infoBadge: '資訊',
    linkCount: (_count, formatted) => `${formatted} 個連結`,
    includesTip: parts => `包含${parts}`,
    appRow: '應用程式',
    removeApp: '移除應用程式名稱',
    includedParts: { text: '視窗文字', links: '連結目標', url: '網址', title: '視窗標題' }
  },
  ar: {
    subtitle: 'أرِ Hermes النافذة التي تعمل عليها بضغطة سريعة على المفاتيح.',
    unavailable: 'تتطلب ميزة Appshots تطبيق Hermes لسطح المكتب.',
    explainerTitle: 'أكثر من لقطة شاشة',
    explainerTitleMac: 'أرفق النافذة التي تعمل فيها',
    explainerLead: key => `اضغط مفتاحَي ${key} معًا، وسيرفق Hermes النافذة الأمامية بمسودتك. لا يُرسل شيء حتى ترسله أنت.`,
    keys: { alt: 'Alt', ctrl: 'Ctrl', command: '⌘' },
    customShortcut: 'اختصار مخصص',
    customShortcutDesc:
      'حدّد المفاتيح ثم اضغط الاختصار الذي تريده. يلزم مفتاح تعديل واحد على الأقل، مثل Ctrl.',
    customShortcutLead: keys =>
      `اضغط ${keys}، وسيرفق Hermes النافذة الأمامية بمسودتك. لا يُرسل شيء حتى ترسله أنت.`,
    stillActive: keys => `لا يزال نشطًا: ${keys}.`,
    takenByHermes: use => `يستخدم Hermes هذا الاختصار بالفعل من أجل «${use}» — اختر اختصارًا مختلفًا.`,
    keyUnsupported: 'لا يستطيع Hermes استخدام هذا المفتاح في اختصار. اختر مفتاحًا آخر.',
    altGrWarning:
      'على لوحات المفاتيح التي بها مفتاح AltGr، مثل الألمانية، قد تكتب هذه التركيبة رمزًا. ما دامت اختصار Appshot لديك، لن تتمكن من كتابة ذلك الرمز في أي تطبيق.',
    shiftWarning:
      'تكتب هذه التركيبة رمزًا، مثل حرف كبير. ما دامت اختصار Appshot لديك، لن تتمكن من كتابة ذلك الرمز في أي تطبيق.',
    windowsKey: 'لا يستطيع Windows منح Hermes اختصارًا يتضمن مفتاح Windows. اختر اختصارًا مع Ctrl أو Alt أو Shift.',
    summary: {
      image: 'حاليًا، Appshot هو الصورة فقط، مثل لقطة شاشة عادية.',
      info: 'إلى جانب الصورة، يقرأ Hermes أيضًا التطبيق والصفحة اللذين تعرضهما النافذة.',
      full: 'هذا يتجاوز لقطة الشاشة بكثير: يقرأ Hermes أيضًا كل نص النافذة، حتى الأجزاء التي تحتاج إلى التمرير لرؤيتها، ووجهات روابطها.'
    },
    parts: {
      image: 'صورة النافذة',
      info: 'اسم التطبيق وعنوان النافذة وعنوان الويب',
      text: 'نص النافذة، بما فيه ما هو خارج المنطقة الظاهرة',
      links: 'وجهات الروابط'
    },
    partsShort: { image: 'صورة', info: 'التطبيق · العنوان · الرابط', text: 'النص', links: 'روابط' },
    pause: 'إيقاف الحركة مؤقتًا',
    play: 'تشغيل الحركة',
    mac: 'سيتوفر نص النوافذ على macOS لاحقًا.',
    frontTitle: 'النافذة الأمامية فقط',
    frontText:
      'يلتقط Hermes النافذة الأمامية التي ضغطت فيها المفاتيح فقط. لا تُضمَّن أبدًا النوافذ الأخرى أو التطبيقات الأخرى أو علامات تبويب المتصفح.',
    neverTitle: 'لا يُقرأ أبدًا، حتى في المقدمة',
    never: ['حقول كلمات المرور', 'النص في تطبيقات إدارة كلمات المرور', 'مطالبات تسجيل الدخول والمسؤول (UAC)'],
    secretsTitle: 'تُخفى المفاتيح والرموز المميزة',
    secretsText:
      'تُزال مفاتيح API والرموز المميزة وكلمات المرور الموجودة في نص النافذة وعنوانها وروابطها على جهازك قبل إرسال أي شيء. لا تُعدَّل الصورة نفسها.',
    askFirst: 'التطبيقات والمواقع الحساسة تسأل أولًا',
    askFirstText:
      'تسأل تطبيقات المراسلة والبريد ومواقعها على الويب قبل التقاط أي شيء، حتى الصورة. وكذلك تطبيقات إدارة كلمات المرور وخزائن كلمات المرور التي يتعرّف عليها Hermes في المتصفح، ولا يُرفق منها أبدًا أكثر من الصورة واسم التطبيق.',
    shortcut: 'الاختصار',
    capture: 'الالتقاط',
    level: 'محتوى Appshot',
    levelDesc: 'مقدار ما يقرؤه Hermes من النافذة.',
    image: 'صورة فقط',
    info: 'صورة ومعلومات التطبيق',
    full: 'السياق الكامل',
    pictureOnly: 'الصورة فقط، مثل لقطة شاشة عادية.',
    metadata:
      'الصورة مع اسم التطبيق وعنوان النافذة، وعنوان الويب في المتصفحات. لا يقرأ Hermes إلا شريط العنوان وشريط الرابط.',
    content: 'كل ما يستطيع Hermes قراءته في النافذة: نصها، بما فيه الرسائل خارج المنطقة الظاهرة، ووجهات روابطها.',
    includes: 'يتضمن',
    after: 'بعد الالتقاط',
    afterDesc: 'هل يظهر Hermes في المقدمة بعد وضع Appshot في مسودتك.',
    shutterSound: 'صوت الغالق',
    shutterSoundDesc: 'يُشغّل نقرة كاميرا قصيرة عند التقاط Appshot. كتم الأصوات يوقفه أيضًا.',
    forward: 'إظهار Hermes في المقدمة',
    background: 'البقاء في الخلفية',
    destination: 'الوجهة',
    auto: 'تلقائي',
    current: 'المحادثة الحالية',
    new: 'محادثة جديدة',
    timing: 'يختار الوضع التلقائي آخر محادثة استخدمتها خلال 60 ثانية، وإلا ينشئ مسودة جديدة.',
    sensitive: 'تطبيقات ومواقع حساسة',
    ask: 'تسأل هذه التطبيقات والمواقع قبل التقاط أي شيء، حتى الصورة. فعّل «السماح دائمًا» ليتوقف أحدها عن السؤال: عندها لا يُرفق أكثر من لقطة الشاشة واسم التطبيق، ما لم تختر المزيد. وتسأل أيضًا تطبيقات إدارة كلمات المرور وخزائن كلمات المرور التي يتعرّف عليها Hermes في المتصفح. وعندما تسمح بأحد هذه التطبيقات دائمًا، يظهر هنا.',
    allow: 'السماح دائمًا',
    alwaysFor: app => `السماح دائمًا لـ ${app}`,
    scopeFor: app => `ما يُرفق لـ ${app}`,
    scopeMinimal: 'لقطة الشاشة واسم التطبيق',
    removeFor: app => `إزالة ${app}`,
    addApp: 'إضافة تطبيق أو موقع',
    addLabel: 'ملف البرنامج أو الموقع',
    addHint: 'اسم ملف ‎.exe الخاص بالتطبيق كما يظهر في «التفاصيل» في إدارة المهام، أو عنوان موقع مثل mail.example.com أو example.com/mail.',
    invalid: 'أدخل اسم ملف ينتهي بـ ‎.exe، مثل example.exe، أو عنوان موقع مثل mail.example.com.',
    duplicate: app => `${app} موجود في القائمة بالفعل.`,
    addPasswordManager: 'تسأل تطبيقات إدارة كلمات المرور أولًا دائمًا. وعندما تسمح بأحدها دائمًا، يظهر هنا.',
    add: 'إضافة',
    reset: 'إعادة ضبط القائمة والأذونات',
    empty: 'لا توجد تطبيقات أو مواقع حساسة في القائمة. ما زالت تطبيقات إدارة كلمات المرور تسأل أولًا، ما لم تسمح بها دائمًا.',
    website: 'موقع ويب',
    passwordManagerRow: 'مدير كلمات مرور. لا يُرفق أبدًا أكثر من لقطة الشاشة واسم التطبيق.',
    blocked: 'التطبيقات المحمية',
    blockedDesc:
      'لا يُرفق Hermes أبدًا النص أو العناوين أو الروابط من تطبيقات إدارة كلمات المرور أو من خزائن كلمات المرور التي يتعرّف عليها في المتصفح، حتى بعد أن تسمح بها. لا تُلتقط أبدًا مطالبات تسجيل الدخول والمسؤول (UAC) والأمان في Windows، ولا حتى كصورة. لا يمكن تغيير ذلك.',
    learnMore: 'معرفة المزيد',
    learnMoreDesc: 'كيف يقرأ Hermes النافذة ويخفي الأسرار',
    learnRead:
      'يقرأ Hermes نص النافذة عبر Windows UI Automation، وهي شجرة إمكانية الوصول التي تستخدمها قارئات الشاشة. لا يرى إلا ما يتيحه التطبيق هناك، وفي النافذة الأمامية فقط.',
    learnSecrets:
      'قبل إرفاق أي شيء، يخفي Hermes ما يشبه كلمة مرور أو مفتاح API أو رمزًا مميزًا أو مفتاحًا خاصًا في نص النافذة وعنوانها والرابط والروابط. يحدث ذلك دائمًا على جهازك ولا يمكن إيقافه.',
    learnPicture: 'لا تُعدَّل الصورة نفسها أبدًا. كل ما يظهر على الشاشة يكون فيها، لذا راجعها قبل الإرسال.',
    learnAdmin: 'التطبيقات التي تعمل بصلاحيات المسؤول تعطي الصورة فقط.',
    learnSites:
      'لكي يتعرّف Hermes على موقع حساس، يفحص العنوان في المتصفحات التي يعرفها قبل السؤال، حتى مع «صورة فقط». لا يرسل هذا الفحص العنوان ولا يحفظه. وإذا بقي في القائمة موقع يسأل وتعذّرت قراءة العنوان، مثلًا لأن الموقع مثبّت كتطبيق، يسأل Hermes في كل مرة ولا يعرض سوى «السماح مرة واحدة». وإذا كان موقع آخر في القائمة مقصورًا على لقطة الشاشة واسم التطبيق، فلا يُرفق حينها أكثر من ذلك أيضًا. أما خزنة كلمات المرور في المتصفح، فيسأل Hermes عنها عندما يذكر عنوان علامة التبويب مدير كلمات مرور يعرفه. ويعتمد كذلك على عنوان الويب، لكن فقط ما دام في القائمة موقع ما زال يسأل أو موقع قُيِّد ما يُرفق منه. أما الخزنة التي لا يتعرّف عليها بهذه الطريقة، فتُلتقط دون هذا السؤال.',
    consentTitle: app => `${app} مُعلَّم كتطبيق حساس`,
    consentScope: {
      image: 'يلتقط Appshot صورة هذه النافذة فقط.',
      minimal: 'يلتقط Appshot صورة هذه النافذة واسم التطبيق فقط.'
    },
    consentChoice: {
      label: 'ما يُرفق',
      minimal: 'لقطة الشاشة واسم التطبيق فقط',
      info: 'لقطة الشاشة واسم التطبيق وعنوان النافذة والرابط',
      full: 'كل شيء: أيضًا عنوان النافذة والرابط ونص النافذة والروابط',
      hiddenMessages: 'قد يتضمن رسائل غير ظاهرة حاليًا.',
      hiddenContent: 'قد يتضمن محتوى غير ظاهر حاليًا.'
    },
    consentAsk: 'هل تريد الالتقاط على أي حال؟',
    unknownSiteTitle: 'تعذّر على Hermes معرفة هذا الموقع',
    unknownSiteReason: app =>
      `تعذّر على Hermes قراءة العنوان في نافذة ${app} هذه، لذا لا يمكنه معرفة ما إذا كانت تعرض موقعًا حساسًا، مثل موقع مراسلة أو بريد إلكتروني.`,
    passwordTitle: 'تبدو هذه النافذة كمدير كلمات مرور',
    passwordReason: {
      image:
        'لا يُرفق أبدًا نصها أو عنوانها أو رابطها، بل الصورة فقط. ستظهر في الصورة أي كلمة مرور مرئية في النافذة.',
      info:
        'لا يُرفق أبدًا نصها أو عنوانها أو رابطها، بل الصورة واسم التطبيق فقط. ستظهر في الصورة أي كلمة مرور مرئية في النافذة.',
      full:
        'لا يُرفق أبدًا نصها أو عنوانها أو رابطها، بل الصورة واسم التطبيق فقط. ستظهر في الصورة أي كلمة مرور مرئية في النافذة.'
    },
    passwordAsk: 'هل تريد إرفاق الصورة على أي حال؟',
    once: 'السماح مرة واحدة',
    cancel: 'إلغاء',
    remove: 'إزالة',
    links: 'روابط',
    hint:
      'يتضمن Appshot أكثر من الصورة: نص النافذة والتطبيق والعنوان والروابط. انقر على Appshot لعرضها أو إزالتها.',
    settings: 'إعدادات Appshot',
    dismiss: 'إغلاق',
    attached: 'أُرفقت بالمسودة ولم يُرسل شيء.',
    open: 'فتح المسودة',
    elevated: app => `يعمل ${app} بصلاحيات المسؤول، لذا أُرفقت الصورة ومعلومات التطبيق فقط.`,
    unidentified: 'تعذّر على Hermes تحديد النافذة، لذا لم يُرفق أي شيء. حاول مرة أخرى.',
    noPicture: 'لم يحصل Hermes على صورة لهذه النافذة، لذا لم يُرفق أي شيء. حاول مرة أخرى.',
    windowMoved: 'تغيّرت النافذة أو لم تعد في المقدمة عندما أراد Hermes التقاطها، لذا لم يُرفق أي شيء. انقر داخلها ثم حاول مرة أخرى.',
    unanswered: 'لم تتم الإجابة عن السؤال حول هذه النافذة في الوقت المحدد، لذا لم يُرفق أي شيء. حاول مرة أخرى.',
    tooLong: 'استغرق Appshot وقتًا طويلًا، لذا لم يُرفق أي شيء. حاول مرة أخرى.',
    expired: 'لم يعد طلب Appshot هذا صالحًا، لذا لم يُرفق أي شيء. حاول مرة أخرى.',
    notAttached: 'التقط Hermes الصورة لكن تعذّر إرفاقها بمسودة. حاول مرة أخرى.',
    helperUnavailable:
      'مكوّن Hermes الذي يلتقط Appshot لا يعمل، لذا لم يُرفق أي شيء. تحقق من حالته في إعدادات Appshots ثم حاول مرة أخرى.',
    failureCode: code => `الرمز: ${code}`,
    textTooLate: 'استغرق نص النافذة وقتًا طويلًا، لذا أُرفقت الصورة فقط.',
    textContextChanged: 'تغيّر الاتصال أو الوكيل أو إعداد Appshot قبل أن يصبح نص النافذة جاهزًا، لذا أُرفقت الصورة فقط.',
    textNotAttached: 'تعذّر إرفاق ما قرأه Hermes من النافذة. الصورة مرفقة.',
    textIncomplete: 'النص غير مكتمل',
    textGaps: {
      truncated: characters =>
        `تحتوي هذه النافذة على نص أكثر مما يرفقه Hermes: أُدرج أول ${characters} حرف فقط.`,
      partial: 'تعذّرت قراءة جزء من نص هذه النافذة، لذا قد ينقص بعضه.'
    },
    blackArea:
      'جزء كبير من هذه الصورة أسود. إذا كان هناك فيديو قيد التشغيل، فربما يمنع الموقع التقاط صور له. أُرفق Appshot على أي حال.',
    blockedWindow: 'لا يلتقط Hermes أبدًا مطالبات تسجيل الدخول والمسؤول (UAC) والأمان. لم يُرفق أي شيء.',
    protectedWindow: app => `يمنع ${app} التقاط صور لنافذته، لذا لم يُرفق أي شيء.`,
    protectedHints: {
      signal: notice => `${notice} للسماح بذلك، أوقف «تأمين الشاشة» في إعدادات الخصوصية في Signal.`
    },
    notInFront: app =>
      `لم يعد ${app} في المقدمة بعد أن سمحت به، لذا لم يُلتقط أي شيء. انقر داخل ${app} ثم جرّب الاختصار مرة أخرى.`,
    appInfo: 'معلومات التطبيق',
    readingText: 'جارٍ قراءة نص النافذة…',
    pictureUnavailable: 'الصورة غير متاحة',
    infoBadge: 'معلومات',
    linkCount: (count, formatted) => AR_LINKS[new Intl.PluralRules('ar').select(count)](formatted),
    includesTip: parts => `يتضمن ${parts}`,
    appRow: 'التطبيق',
    removeApp: 'إزالة اسم التطبيق',
    includedParts: { text: 'نص النافذة', links: 'وجهات الروابط', url: 'عنوان الويب', title: 'عنوان النافذة' }
  }
}

export const appshotCopy = redesignCopy('appshots', COPY)
