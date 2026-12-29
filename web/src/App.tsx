import { flushSync } from "react-dom";
import { LabelBrowser } from "./components/core/LabelBrowser";
import { t, useLanguage } from "./lib/i18n";
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, Redirect, Route, Switch, useLocation } from "wouter";
import { useLocationProperty } from "wouter/use-browser-location";
import {
  useAuth,
  useCaptureOutbox,
  useApiQuery,
  api,
  useLiveChanges,
  useOwner,
  useSyncState,
  useHosted,
  useManifest,
  useWorkspaceIssue,
  useWorkspaceRole,
} from "./lib";
import { useInstanceAppearance } from "./features/Appearance";
import { libraryCommandAvailable, usePlugins } from "./features/TimelineSlots";
import type { CommandOrigin } from "./features/Slots";
import Timeline from "./pages/Timeline";
import { Icon, type IconName } from "./components/core/Icon";
import { useToast } from "./components/core/Toast";
import { NotFound } from "./components/core/NotFound";
import { openComposer } from "./lib/composer";
import { formatShortcut } from "./lib/platform";
import { saveNotesLayout, useNotesLayout } from "./lib/notes-layout";
import { useModalFocus } from "./components/core/useModalFocus";
import { NotificationLink } from "./features/Notifications";
import { AccountIdentityLink } from "./features/AccountIdentity";
import { hasCompletedGuide, markGuideCompleted } from "./lib/guide";
import { supportsCollections } from "./features/collectionsAccess";
import { isBundledPlugin } from "./lib/localizePlugins";
import { commandSuccessMessage } from "./features/vocabularyData";
const loadNote = () => import("./pages/Note");
const loadPalette = () => import("./components/core/Palette");
// React.lazy keeps a failed import for good, so "Try again" builds fresh ones.
function lazyPages() {
  return {
    Palette: lazy(() =>
      loadPalette().then((module) => ({ default: module.Palette })),
    ),
    SpaceSwitcher: lazy(() =>
      import("./features/Collaboration").then((module) => ({
        default: module.SpaceSwitcher,
      })),
    ),
    KeyboardShortcuts: lazy(
      () => import("./components/core/KeyboardShortcuts"),
    ),
    AskPage: lazy(() => import("./pages/Ask")),
    LibraryDialog: lazy(() => import("./features/LibraryDialog")),
    FirstRunGuide: lazy(() =>
      import("./components/core/FirstRunGuide").then((module) => ({
        default: module.FirstRunGuide,
      })),
    ),
    NotificationsPage: lazy(() => import("./pages/Notifications")),
    SharedNotesPage: lazy(() => import("./pages/SharedNotes")),
    NotePage: lazy(loadNote),
    ThinkingDeskPage: lazy(() => import("./pages/ThinkingDesk")),
    CollectionsPage: lazy(() => import("./pages/Collections")),
    DecisionManager: lazy(() => import("./features/DecisionManager")),
    PluginRailViews: lazy(() => import("./features/PluginRailViews")),
    SearchPage: lazy(() => import("./pages/Search")),
    DraftsPage: lazy(() => import("./pages/Drafts")),
    AuthPage: lazy(() => import("./pages/Auth")),
    SettingsPage: lazy(() =>
      import("./features/Settings").then((m) => ({ default: m.SettingsPage })),
    ),
    ReviewPage: lazy(() =>
      import("./features/Review").then((m) => ({ default: m.ReviewPage })),
    ),
    StatusPage: lazy(() =>
      import("./features/Settings").then((m) => ({ default: m.StatusPage })),
    ),
  };
}
let pages = lazyPages();
type PageName = keyof typeof pages;
const chunkFailure = (error: unknown) =>
  error instanceof Error &&
  /dynamically imported module|module script failed|unable to preload/i.test(
    error.message,
  );
/** One automatic reload per 10 s: a deploy renamed the chunks, a fresh page has the new names. */
function reloadOnce() {
  try {
    const last = Number(sessionStorage.getItem("spunto:chunk-reload") ?? 0);
    if (Date.now() - last < 10000) return false;
    sessionStorage.setItem("spunto:chunk-reload", String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}
const moduleEntry = 'script[type="module"][src]';

// Browsers also report canceled imports during normal navigation as chunk failures.
// Only an updated entry confirms that a deployment changed the asset names.
async function reloadIfBuildChanged(boundarySignal: AbortSignal) {
  const current = document.querySelector(moduleEntry)?.getAttribute("src");
  if (!current) return;
  const originalUrl = location.href;
  try {
    const signal = AbortSignal.any([boundarySignal, AbortSignal.timeout(3000)]);
    const response = await fetch("/", {
      cache: "no-store",
      credentials: "omit",
      mode: "same-origin",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal,
    });
    if (!response.ok) return;
    const fresh = new DOMParser()
      .parseFromString(await response.text(), "text/html")
      .querySelector(moduleEntry)
      ?.getAttribute("src");
    if (
      !signal.aborted &&
      fresh &&
      fresh !== current &&
      location.href === originalUrl
    )
      reloadOnce();
  } catch {
    // The explicit retry remains available when the build could not be checked.
  }
}

export class LoadBoundary extends Component<
  {
    children: ReactNode;
    location: string;
    onRetry: () => void;
    /** Replaces the page-sized message where a part of the shell failed. */
    fallback?: (tryAgain: () => void) => ReactNode;
  },
  { failed: boolean; failedChunk: boolean }
> {
  state = { failed: false, failedChunk: false };
  private chunkProbe?: AbortController;
  private cancelChunkProbe() {
    this.chunkProbe?.abort();
    this.chunkProbe = undefined;
  }
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, failedChunk: chunkFailure(error) };
  }
  componentDidCatch(error: unknown) {
    this.cancelChunkProbe();
    if (chunkFailure(error) && navigator.onLine) {
      this.chunkProbe = new AbortController();
      void reloadIfBuildChanged(this.chunkProbe.signal);
    }
  }
  componentDidMount() {
    window.addEventListener("online", this.retry);
  }
  componentWillUnmount() {
    this.cancelChunkProbe();
    window.removeEventListener("online", this.retry);
  }
  componentDidUpdate(previous: { location: string }) {
    if (previous.location !== this.props.location) {
      this.cancelChunkProbe();
      if (this.state.failed) this.setState({ failed: false });
    } else if (!this.state.failed) {
      this.cancelChunkProbe();
    }
  }
  retry = () => {
    if (!this.state.failed) return;
    this.cancelChunkProbe();
    this.props.onRetry();
    this.setState({ failed: false });
  };
  tryAgain = () => {
    if (this.state.failedChunk && navigator.onLine) {
      this.cancelChunkProbe();
      location.reload();
    } else this.retry();
  };
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.tryAgain);
    return (
      <div className="empty" role="alert">
        <h1>{t("app.something_didn_t_load")}</h1>
        <p>{t("app.anything_you_typed_is_kept_on_this_device")}</p>
        <button className="button primary" onClick={this.tryAgain}>
          {t("app.try_again")}
        </button>
      </div>
    );
  }
}
function railFailure(tryAgain: () => void) {
  return (
    <p className="muted" role="alert">
      <span className="rail-label">{t("app.something_didn_t_load")} </span>
      <button className="button" onClick={tryAgain}>
        {t("app.try_again")}
      </button>
    </p>
  );
}
/** The page is inert under an overlay, so one that failed to load still needs its way out. */
function OverlayFailure({
  tryAgain,
  onClose,
  returnFocus,
}: {
  tryAgain: () => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog, true, onClose, returnFocus);
  return (
    <div className="overlay">
      <section
        ref={dialog}
        className="palette card"
        role="dialog"
        aria-modal="true"
        aria-label={t("app.something_didn_t_load")}
      >
        <p>{t("app.something_didn_t_load")}</p>
        <div className="row">
          <button className="button" data-modal-initial onClick={onClose}>
            {t("app.close")}
          </button>
          <button className="button primary" onClick={tryAgain}>
            {t("app.try_again")}
          </button>
        </div>
      </section>
    </div>
  );
}
/** The label is hidden while the rail is collapsed, so the link carries it as its name and tooltip. */
function RailLink({
  href,
  section = href,
  icon,
  label,
  collapsed,
  close,
}: {
  href: string;
  /** The address prefix that marks this link as the current page. */
  section?: string;
  icon: IconName;
  label: string;
  collapsed: boolean;
  close: () => void;
}) {
  const [location] = useLocation();
  const current =
    section === "/" ? location === "/" : location.startsWith(section);
  return (
    <Link
      href={href}
      aria-label={label}
      title={collapsed ? label : undefined}
      onClick={close}
      aria-current={current ? "page" : undefined}
    >
      <Icon name={icon} />
      <span className="rail-label">{label}</span>
    </Link>
  );
}
function Rail({
  collapsed,
  open,
  close,
  onPalette,
  onLibraryStats,
  onRetry,
  blocked,
  returnFocus,
}: {
  collapsed: boolean;
  open: boolean;
  close: () => void;
  onPalette: (trigger: HTMLElement) => void;
  onLibraryStats?: (trigger: HTMLElement) => void;
  onRetry: (name: PageName) => void;
  blocked: boolean;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  useLanguage();
  const [location] = useLocation();
  const hosted = useHosted();
  const plugins = usePlugins();
  const role = useWorkspaceRole();
  const thinkingDesk =
    role === "owner" &&
    plugins.data?.plugins.some(
      (p) =>
        p.id === "thinking-desk" &&
        isBundledPlugin(p) &&
        (p.state === undefined || p.state === "enabled"),
    );
  const collections =
    role === "owner" &&
    plugins.data?.plugins.some(
      (plugin) =>
        plugin.id === "context-packs" &&
        isBundledPlugin(plugin) &&
        (plugin.state === undefined || plugin.state === "enabled") &&
        supportsCollections(plugin),
    );
  const sync = useSync();
  const panel = useRef<HTMLElement>(null);
  useModalFocus(panel, open, close, returnFocus);
  const rail = { collapsed, close };
  return (
    <>
      <aside
        ref={panel}
        className={"rail" + (open ? " open" : "")}
        aria-label={t("app.navigation")}
        role={open ? "dialog" : undefined}
        aria-modal={open || undefined}
        inert={blocked}
      >
        <div className="rail-heading">
          <Link
            href="/"
            className="wordmark"
            aria-label={t("app.spunto_home")}
            onClick={close}
          >
            <span className="wordmark-text">spunto</span>
            <span>.</span>
          </Link>
          <button
            className="button rail-close"
            aria-label={t("app.close_navigation")}
            data-modal-initial
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </div>
        <button
          className="row rail-search"
          aria-label={t("app.search_and_commands")}
          title={collapsed ? t("app.search_and_commands") : undefined}
          onClick={(event) => {
            close();
            onPalette(event.currentTarget);
          }}
        >
          <span>
            <Icon name="search" />{" "}
            <span className="rail-label">{t("app.search")}</span>
          </span>
          <kbd>{formatShortcut("mod+k")}</kbd>
        </button>
        {hosted && (
          <LoadBoundary
            location={location}
            onRetry={() => onRetry("SpaceSwitcher")}
            fallback={railFailure}
          >
            <Suspense fallback={null}>
              <pages.SpaceSwitcher close={close} />
            </Suspense>
          </LoadBoundary>
        )}
        <nav>
          <RailLink
            {...rail}
            href="/drafts"
            icon="edit"
            label={t("drafts.title")}
          />
          <RailLink
            {...rail}
            href="/"
            icon="notes"
            label={t("app.all_notes")}
          />
          {thinkingDesk && (
            <RailLink
              {...rail}
              href="/thinking-desk"
              icon="branch"
              label={t("plugin.thinking-desk.name")}
            />
          )}
          {role === "owner" &&
            plugins.data?.plugins.some(
              (plugin) =>
                plugin.id === "decision-journal" &&
                isBundledPlugin(plugin) &&
                (plugin.state === undefined || plugin.state === "enabled"),
            ) && (
              <RailLink
                {...rail}
                href="/decisions"
                icon="cbox"
                label={t("plugin.decision-journal.views.journal.title")}
              />
            )}
          {collections && (
            <RailLink
              {...rail}
              href="/collections"
              icon="archive"
              label={t("collections.title")}
            />
          )}
          {onLibraryStats && (
            <button
              className="rail-action"
              onClick={(event) => onLibraryStats(event.currentTarget)}
              aria-label={t("plugin.library-stats.name")}
              title={collapsed ? t("plugin.library-stats.name") : undefined}
            >
              <Icon name="stats" />
              <span className="rail-label">
                {t("plugin.library-stats.name")}
              </span>
            </button>
          )}
          <RailLink
            {...rail}
            href="/archive"
            icon="archive"
            label={t("app.archive")}
          />
          <RailLink
            {...rail}
            href="/trash"
            icon="trash"
            label={t("app.trash")}
          />
        </nav>
        {hosted && (
          <nav>
            <NotificationLink close={close} />
            <RailLink
              {...rail}
              href="/shared"
              icon="link"
              label={t("app.shared_with_me")}
            />
          </nav>
        )}
        {(!collapsed || open) && (
          <LoadBoundary
            location={location}
            onRetry={() => onRetry("PluginRailViews")}
            fallback={railFailure}
          >
            <Suspense fallback={null}>
              <pages.PluginRailViews close={close} />
            </Suspense>
          </LoadBoundary>
        )}
        <LabelBrowser
          close={close}
          active={location.startsWith("/l/") ? decoded(location.slice(3)) : ""}
        />
        <div className="rail-foot">
          <nav>
            <AccountIdentityLink close={close} />
            <RailLink
              {...rail}
              href="/settings/appearance"
              section="/settings"
              icon="tune"
              label={t("app.settings")}
            />
          </nav>
          <p role="status">{sync.line}</p>
        </div>
      </aside>
      {open && <div className="rail-backdrop" onClick={close} />}
    </>
  );
}
/** What the keys below actually do; `?` and the palette open this list. */
function decoded(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return "";
  }
}
/** D33 wording on wide screens; one short line on phones. */
function UnencryptedBand() {
  useLanguage();
  return (
    <div className="banner">
      <span className="banner-long">
        {t("app.not_encrypted_this_server_uses_plain_http_fine")}
      </span>
      <span className="banner-short">
        {t("app.not_encrypted_this_server_uses_plain_http")}
      </span>
    </div>
  );
}
/** j/k land on the card's link to its note, or on the card itself. */
export function NotesLayoutButton() {
  const wide = useNotesLayout() === "wide";
  return (
    <button
      className="button layout-toggle"
      aria-label={t("app.full_width")}
      title={t("app.full_width")}
      aria-pressed={wide}
      onClick={() => saveNotesLayout(wide ? "column" : "wide")}
    >
      <Icon name="width" />
    </button>
  );
}
function focusEntry(entry: HTMLElement) {
  const link = entry.querySelector<HTMLElement>('a[href^="/n/"]');
  if (link) return link.focus();
  entry.tabIndex = -1;
  entry.focus();
}
let entryDepth = -1;
let lastLocation = "";
const scrollPositions = new Map<string, number>();
const scrollAnchors = new Map<string, { id: string; top: number }>();
if (typeof history !== "undefined") history.scrollRestoration = "manual";
/** The number this history entry was given, when Back or a reload returns to it. */
function savedDepth() {
  const state: unknown = history.state;
  return state && typeof state === "object" && "spuntoDepth" in state
    ? Number(state.spuntoDepth)
    : NaN;
}
const scrollKey = "spunto:scroll";
/** Where this entry was when its page was reloaded, or dropped by a phone in the background. */
function reloadedPosition(key: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(scrollKey) ?? "null");
    return saved?.key === key ? Number(saved.top) || 0 : 0;
  } catch {
    return 0;
  }
}
/**
 * Numbers each history entry (in history.state) so Back can tell whether the
 * previous entry is still this app, and puts each list back where it was left.
 */
function useHistoryEntries(location: string) {
  useLayoutEffect(() => {
    const opened = /^\/n\/([^/]+)$/.exec(lastLocation)?.[1];
    lastLocation = location;
    const state: unknown = history.state;
    const saved = savedDepth();
    const returning = Number.isInteger(saved);
    entryDepth = returning ? saved : entryDepth + 1;
    if (!returning)
      history.replaceState(
        {
          ...(state && typeof state === "object" ? state : {}),
          spuntoDepth: entryDepth,
        },
        "",
      );
    try {
      sessionStorage.setItem("spunto:in-app-nav", entryDepth > 0 ? "1" : "0");
    } catch {}
    const key = entryDepth + location;
    const previous = returning ? scrollAnchors.get(key) : undefined;
    const anchor = previous?.id === opened ? previous : undefined;
    const reloaded =
      returning && !scrollPositions.has(key) ? reloadedPosition(key) : 0;
    // After a reload the notes are requested again, which takes longer than drawing a cached list.
    const deadline = reloaded ? performance.now() + 5000 : 0;
    let target = reloaded || (returning && scrollPositions.get(key)) || 0;
    let frame = 0,
      tries = 0,
      height = 0,
      steady = 0,
      placed = 0,
      restoring = true;
    // A cached list renders at once, then still grows ("Show more" appears after it is measured)
    // and a list still loading grows later: hold the position until the page height settles.
    const restore = () => {
      // Measured spacers can replace estimates while a note is open.
      // Keep the opened card at the same viewport offset as its page settles.
      if (anchor) {
        const row = document.querySelector<HTMLElement>(
          `article.entry[data-note-id="${CSS.escape(anchor.id)}"]`,
        );
        if (row)
          target = Math.max(
            0,
            window.scrollY + row.getBoundingClientRect().top - anchor.top,
          );
      }
      const now = document.documentElement.scrollHeight;
      // Moved while nothing grew: the reader dragged the scrollbar.
      if (deadline && now === height && Math.abs(window.scrollY - placed) > 1) {
        restoring = false;
        return remember();
      }
      window.scrollTo(0, target);
      placed = window.scrollY;
      steady =
        now === height && Math.abs(window.scrollY - target) <= 1
          ? steady + 1
          : 0;
      height = now;
      if (
        restoring &&
        target &&
        steady < 3 &&
        (tries++ < 60 || performance.now() < deadline)
      )
        frame = requestAnimationFrame(restore);
      else {
        restoring = false;
        // Back from a note gives focus to its card, without moving the list.
        if (target && opened)
          document
            .querySelector<HTMLElement>(
              `article.entry[data-note-id="${CSS.escape(opened)}"] a.time`,
            )
            ?.focus({ preventScroll: true });
      }
    };
    const stop = (event?: Event) => {
      if (
        (event?.type === "pointerdown" || event?.type === "keydown") &&
        event.target instanceof Element
      ) {
        const row = event.target.closest<HTMLElement>(
          "article.entry[data-note-id]",
        );
        if (row?.dataset.noteId) {
          scrollAnchors.set(key, {
            id: row.dataset.noteId,
            top: row.getBoundingClientRect().top,
          });
          scrollPositions.set(key, window.scrollY);
        }
      }
      restoring = false;
      cancelAnimationFrame(frame);
    };
    const remember = () => {
      if (!restoring) scrollPositions.set(key, window.scrollY);
    };
    const save = () => {
      try {
        const top = restoring ? target : window.scrollY;
        sessionStorage.setItem(scrollKey, JSON.stringify({ key, top }));
      } catch {}
    };
    restore();
    const intents = ["wheel", "touchstart", "keydown", "pointerdown"];
    for (const intent of intents)
      window.addEventListener(intent, stop, { passive: true });
    window.addEventListener("scroll", remember, { passive: true });
    window.addEventListener("pagehide", save);
    // A phone can drop a hidden tab without another event.
    window.addEventListener("visibilitychange", save);
    return () => {
      stop();
      for (const intent of intents) window.removeEventListener(intent, stop);
      window.removeEventListener("scroll", remember);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("visibilitychange", save);
    };
  }, [location]);
}
/** Back to the previous view when it is part of this app, else home. */
function goBack(navigate: (path: string) => void) {
  if (entryDepth > 0) history.back();
  else navigate("/");
}
const notes = (count: number) => t("count.note", { count });
function useSync() {
  const meta = useApiQuery(["meta"], api.meta);
  const { online, waiting } = useSyncState();
  // Once the server has answered, the change feed knows when it is back; a failed refresh does not.
  const offline = !online || meta.isLoadingError;
  return {
    offline,
    line: meta.isPending
      ? t("app.connecting")
      : offline
        ? waiting
          ? t("app.offline_value1_waiting", { value1: notes(waiting) })
          : t("app.offline")
        : waiting
          ? t("drafts.waiting", { count: waiting })
          : t("app.synced"),
  };
}
const collapsedKey = "spunto:rail-collapsed";
function readCollapsed() {
  try {
    return localStorage.getItem(collapsedKey) === "1";
  } catch {
    return false;
  }
}
function CantReachServer({
  trying = false,
  tryAgain,
}: {
  trying?: boolean;
  tryAgain: () => void;
}) {
  return (
    <main className="auth">
      <div className="auth-state">
        <span className="wordmark">
          spunto<span>.</span>
        </span>
        <p role="alert">{t("app.can_t_reach_the_server")}</p>
        <button className="button" disabled={trying} onClick={tryAgain}>
          {trying ? t("app.trying") : t("app.try_again")}
        </button>
      </div>
    </main>
  );
}
/** Says so when starting takes long, and offers a fresh start when a request hangs. */
function Starting() {
  const [waited, setWaited] = useState<"slow" | "stuck">();
  useEffect(() => {
    const slow = setTimeout(() => setWaited("slow"), 3000);
    const stuck = setTimeout(() => setWaited("stuck"), 15000);
    return () => {
      clearTimeout(slow);
      clearTimeout(stuck);
    };
  }, []);
  if (waited === "stuck")
    return <CantReachServer tryAgain={() => location.reload()} />;
  return (
    <main className="auth">
      <div className="auth-state">
        <span className="wordmark">
          spunto<span>.</span>
        </span>
        <p role="status">{waited && t("app.connecting")}</p>
      </div>
    </main>
  );
}
export default function App() {
  useLanguage();
  const toast = useToast();
  const auth = useAuth();
  useCaptureOutbox();
  const owner = useOwner();
  const workspaceIssue = useWorkspaceIssue();
  useInstanceAppearance(auth.status === "authenticated");
  const meta = useApiQuery(["meta"], api.meta);
  const sync = useSync();
  const [location, navigate] = useLocation();
  const [, setAttempt] = useState(0);
  /** A part of the shell is rebuilt alone, so the open note stays as it is. */
  function retryPages(name?: PageName) {
    const fresh = lazyPages();
    pages = name ? { ...pages, [name]: fresh[name] } : fresh;
    setAttempt((attempt) => attempt + 1);
  }
  const {
    Palette,
    KeyboardShortcuts,
    AskPage,
    LibraryDialog,
    FirstRunGuide,
    AuthPage,
    NotePage,
    ReviewPage,
    SearchPage,
    DraftsPage,
    SettingsPage,
    SharedNotesPage,
    StatusPage,
    ThinkingDeskPage,
    CollectionsPage,
    DecisionManager,
  } = pages;
  const workspaceRole = useWorkspaceRole();
  const plugins = useManifest(auth.status === "authenticated");
  const canUseLibraryTools = !!owner && workspaceRole === "owner";
  const canAsk =
    canUseLibraryTools &&
    libraryCommandAvailable(plugins.data?.plugins, "ask", "ask");
  const canViewStats =
    canUseLibraryTools &&
    libraryCommandAvailable(plugins.data?.plugins, "library-stats", "summary");
  const signedIn = auth.status === "authenticated";
  useEffect(() => {
    if (!signedIn) return;
    // Fetch the note screen and the palette while idle, so both open offline later.
    const timer = setTimeout(() => {
      void loadNote().catch(() => {});
      void loadPalette().catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
  }, [signedIn]);
  const entrySuffix = useLocationProperty(
    () => window.location.search + window.location.hash,
  );
  const [guideCompleted, setGuideCompleted] = useState(hasCompletedGuide);
  const [guideReplay, setGuideReplay] = useState(false);
  const guideTrigger = useRef<HTMLElement>(null);
  const automaticGuide =
    !guideCompleted &&
    auth.status === "authenticated" &&
    !!owner &&
    !workspaceIssue &&
    location === "/" &&
    !entrySuffix;
  const guideOpen =
    auth.status === "authenticated" &&
    !!owner &&
    (automaticGuide || guideReplay);
  function closeGuide(startWriting: boolean, devices = false) {
    markGuideCompleted();
    setGuideCompleted(true);
    setGuideReplay(false);
    if (devices) navigate("/settings/devices");
    else if (startWriting) {
      navigate("/");
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            workspaceRole === "viewer" ? ".home-picker" : "#composer",
          )
          ?.focus(),
      );
    } else if (guideReplay)
      requestAnimationFrame(() => guideTrigger.current?.focus());
  }
  function showGuide(trigger: HTMLElement) {
    if (document.querySelector("dialog[open]")) return;
    guideTrigger.current = trigger;
    setPalette(false);
    setHelp(false);
    setRailOpen(false);
    setLibraryTool(null);
    setGuideReplay(true);
  }
  const returnToSummary = useRef<number | null>(null);
  const [libraryTool, setLibraryTool] = useState<"stats" | null>(null);
  const [commandResult, setCommandResult] = useState<unknown>(null);
  const [commandOrigin, setCommandOrigin] = useState<CommandOrigin>();
  const [instant, setInstant] = useState(false);
  const [palette, setPalette] = useState(false),
    [help, setHelp] = useState(false),
    [collapsed, setCollapsed] = useState(readCollapsed),
    [railOpen, setRailOpen] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(collapsedKey, collapsed ? "1" : "0");
    } catch {
      // The rail still collapses when browser storage is unavailable.
    }
  }, [collapsed]);
  const overlayTrigger = useRef<HTMLElement>(null);
  const activeLibraryTool =
    libraryTool === "stats" && canViewStats ? libraryTool : null;
  const modalOpen = palette || help || railOpen || !!activeLibraryTool;
  /** A click names its button: WebKit doesn't focus a clicked button. */
  function rememberFocus(trigger = document.activeElement) {
    if (!modalOpen) overlayTrigger.current = trigger as HTMLElement;
  }
  function openLibraryTool(tool: "stats", trigger: HTMLElement) {
    rememberFocus(trigger);
    setRailOpen(false);
    setLibraryTool(tool);
  }
  function openSearch(trigger?: HTMLElement) {
    rememberFocus(trigger);
    setLibraryTool(null);
    setInstant(false);
    setRailOpen(false);
    setHelp(false);
    setPalette(true);
  }
  function closePalette() {
    setPalette(false);
    setCommandResult(null);
  }
  function openHelp() {
    rememberFocus();
    setLibraryTool(null);
    setRailOpen(false);
    setPalette(false);
    setHelp(true);
  }
  useEffect(() => {
    if (!modalOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [modalOpen]);
  useEffect(() => {
    const expanded = window.matchMedia("(min-width: 1024px)");
    const close = () => {
      if (expanded.matches) setRailOpen(false);
    };
    expanded.addEventListener("change", close);
    return () => expanded.removeEventListener("change", close);
  }, []);
  useLiveChanges(auth.status === "authenticated" && !guideOpen);
  useLayoutEffect(() => {
    setCommandResult(null);
    setCommandOrigin(undefined);
    setPalette(false);
    setHelp(false);
    setRailOpen(false);
    setGuideReplay(false);
    returnToSummary.current = null;
    setLibraryTool(null);
  }, [owner]);
  useEffect(() => {
    const returning = returnToSummary.current === entryDepth;
    setLibraryTool(returning ? "stats" : null);
    if (returning) returnToSummary.current = null;
  }, [location]);
  useEffect(() => {
    if (libraryTool && !activeLibraryTool) setLibraryTool(null);
  }, [libraryTool, activeLibraryTool]);
  useEffect(() => {
    const handler = (event: Event) => {
      if (guideOpen || activeLibraryTool) return;
      const detail = (event as CustomEvent).detail;
      const value = detail?.origin ? detail.value : detail;
      const success = commandSuccessMessage(value);
      if (success) {
        toast.show({ message: success });
        return;
      }
      setCommandResult(value);
      setCommandOrigin(detail?.origin);
      setInstant(false);
      overlayTrigger.current = document.activeElement as HTMLElement;
      setRailOpen(false);
      setHelp(false);
      setPalette(true);
    };
    window.addEventListener("spunto:command-result", handler);
    return () => window.removeEventListener("spunto:command-result", handler);
  }, [guideOpen, toast, activeLibraryTool]);
  useEffect(() => {
    if (
      auth.status === "authenticated" &&
      (location === "/login" || location === "/setup")
    )
      navigate("/");
  }, [auth.status, location, navigate]);
  useHistoryEntries(location);
  useEffect(() => {
    let goPressed = 0;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const palettePressed =
        (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      if (
        guideOpen ||
        activeLibraryTool ||
        document.querySelector("dialog[open]")
      ) {
        if (palettePressed) e.preventDefault();
        return;
      }
      const target = e.target as HTMLElement;
      if (palettePressed) {
        e.preventDefault();
        setInstant(true);
        if (!palette && !help && !railOpen)
          overlayTrigger.current = document.activeElement as HTMLElement;
        setRailOpen(false);
        setHelp(false);
        setPalette((v) => !v);
        return;
      }
      // Single keys never fire while typing, inside a dialog, or with a modifier held.
      if (
        target.closest(
          'input,textarea,select,[contenteditable=true],[role="dialog"]',
        ) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const entry = target.closest<HTMLElement>("#main .entry[data-note-id]");
      const entryAction = (action: string) => {
        if (!entry) return false;
        e.preventDefault();
        entry.dispatchEvent(
          new CustomEvent("spunto:entry-action", { detail: action }),
        );
        return true;
      };
      const go = Date.now() - goPressed < 1500;
      goPressed = 0;
      if (go) {
        if (e.key === "l") {
          e.preventDefault();
          if (matchMedia("(min-width: 1024px)").matches) {
            // The first link must be visible before WebKit will focus it.
            flushSync(() => setCollapsed(false));
            (
              document.querySelector<HTMLElement>(".label-tree a") ??
              document.querySelector<HTMLElement>(".label-tree input") ??
              document.querySelector<HTMLElement>(".label-tree .overline")
            )?.focus();
          } else {
            rememberFocus();
            setRailOpen(true);
          }
          return;
        }
        const paths: Record<string, string> = {
          a: "/",
          t: "/trash",
          s: "/settings/appearance",
        };
        if (paths[e.key]) {
          e.preventDefault();
          if (location !== paths[e.key]) navigate(paths[e.key]);
        }
        return;
      }
      if (e.key === "Escape") {
        if (location.startsWith("/n/")) goBack(navigate);
      } else if (e.key === "j" || e.key === "k") {
        const entries = [
          ...document.querySelectorAll<HTMLElement>(
            "#main .entry[data-note-id]",
          ),
        ];
        if (!entries.length) return;
        e.preventDefault();
        const at = entry ? entries.indexOf(entry) : -1;
        const next =
          entries[
            Math.min(
              Math.max(
                at + (e.key === "j" ? 1 : at < 0 ? entries.length : -1),
                0,
              ),
              entries.length - 1,
            )
          ];
        focusEntry(next);
      } else if (e.key === "o" || (e.key === "Enter" && target === entry)) {
        if (!entry) return;
        e.preventDefault();
        navigate("/n/" + entry.dataset.noteId);
      } else if (e.key === "e") {
        if (entryAction("edit")) return;
        const edit = document.querySelector<HTMLElement>(
          "#main button[data-edit-note]",
        );
        if (edit) {
          e.preventDefault();
          edit.click();
        }
      } else if (e.key === "p") entryAction("pin");
      else if (e.key === "#") entryAction("label");
      else if (e.key === "y") entryAction("archive");
      else if (e.key === "Y") entryAction("trash");
      else if (e.key === "z") toast.act();
      else if (e.key === "n") {
        e.preventDefault();
        openComposer(location, navigate);
      } else if (e.key === "/") {
        e.preventDefault();
        setInstant(true);
        overlayTrigger.current = document.activeElement as HTMLElement;
        setRailOpen(false);
        setHelp(false);
        setPalette(true);
      } else if (e.key === "[") {
        setCollapsed((v) => !v);
      } else if (e.key === "?") {
        e.preventDefault();
        openHelp();
      } else if (e.key === "g") goPressed = Date.now();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [
    location,
    navigate,
    palette,
    help,
    railOpen,
    guideOpen,
    activeLibraryTool,
    toast,
  ]);
  if (auth.status === "unreachable")
    return (
      <CantReachServer trying={auth.reconnecting} tryAgain={auth.reconnect} />
    );
  if (auth.status === "loading" || (auth.status === "authenticated" && !owner))
    return <Starting />;
  if (auth.status !== "authenticated")
    return (
      <LoadBoundary location={location} onRetry={() => retryPages()}>
        <Suspense
          fallback={<main className="auth">{t("app.opening_your_notes")}</main>}
        >
          <AuthPage
            setup={auth.status === "setup" || location === "/setup"}
            band={meta.data?.unencrypted ? <UnencryptedBand /> : null}
          />
        </Suspense>
      </LoadBoundary>
    );
  const app = (
    <div
      key={owner}
      data-home={location === "/"}
      data-ask-page={location === "/ask"}
      data-artwork-surface={
        !location.startsWith("/n/") && !location.startsWith("/shared/n/")
      }
      hidden={guideReplay}
      className={"app" + (collapsed ? " collapsed" : "")}
    >
      <a href="#main" className="skip-link" inert={modalOpen}>
        {t("app.skip_to_notes")}
      </a>
      <Rail
        collapsed={collapsed}
        open={railOpen}
        close={() => setRailOpen(false)}
        onPalette={openSearch}
        onLibraryStats={
          canViewStats
            ? (trigger) => openLibraryTool("stats", trigger)
            : undefined
        }
        onRetry={retryPages}
        blocked={palette || help || !!activeLibraryTool}
        returnFocus={overlayTrigger}
      />
      <header className="topbar" inert={modalOpen}>
        <button
          className="button"
          aria-label={t("app.open_navigation")}
          aria-expanded={railOpen}
          onClick={(event) => {
            rememberFocus(event.currentTarget);
            setRailOpen(true);
          }}
        >
          <Icon name="menu" />
        </button>
        <Link href="/" className="wordmark">
          spunto<span>.</span>
        </Link>
        <button
          className="button hero-search"
          aria-label={t("app.search")}
          onClick={(event) => openSearch(event.currentTarget)}
        >
          <Icon name="search" />
        </button>
        {canAsk && location === "/" && (
          <button
            className="button"
            data-ask-launcher
            aria-label={t("plugin.ask.name")}
            title={t("plugin.ask.name")}
            onClick={() => navigate("/ask")}
          >
            <Icon name="ask" />
          </button>
        )}
        {location === "/" && <NotesLayoutButton />}
        <Link
          href="/settings"
          className="button home-settings"
          aria-label={t("app.settings")}
        />
      </header>
      {location === "/" && (
        <button
          className="home-picker"
          inert={modalOpen}
          aria-label={t("app.open_navigation")}
          onClick={(event) => {
            rememberFocus(event.currentTarget);
            setRailOpen(true);
          }}
          aria-expanded={railOpen}
        >
          {t("app.all_notes")}
        </button>
      )}
      <main
        id="main"
        tabIndex={-1}
        inert={modalOpen}
        className={
          "column" +
          (location.startsWith("/n/") ? " note-column" : "") +
          (location === "/ask" ? " ask-column" : "") +
          (location.startsWith("/settings") ? " wide-column" : "")
        }
      >
        {workspaceIssue && (
          <p className="banner" role="alert">
            {workspaceIssue}
          </p>
        )}
        {sync.offline && (
          <div className="banner" role="status">
            {t(
              location === "/ask"
                ? "ask.offline"
                : "app.can_t_reach_the_server_what_you_type",
            )}
          </div>
        )}
        {meta.data?.unencrypted && <UnencryptedBand />}
        <LoadBoundary location={location} onRetry={() => retryPages()}>
          <Suspense
            fallback={
              <p className="page-status" role="status">
                {t("app.opening")}
              </p>
            }
          >
            <Switch>
              <Route path="/">
                <Timeline />
              </Route>
              <Route path="/notes/:id">
                {() => (
                  <Redirect
                    replace
                    to={
                      window.location.pathname.replace(/^\/notes\//, "/n/") +
                      window.location.search +
                      window.location.hash
                    }
                  />
                )}
              </Route>
              <Route path="/n/:id">
                {(params) => <NotePage id={params.id} />}
              </Route>
              <Route path="/notifications">
                <pages.NotificationsPage />
              </Route>
              <Route path="/shared/n/:id">
                {(params) => <SharedNotesPage id={params.id} />}
              </Route>
              <Route path="/shared">
                <SharedNotesPage />
              </Route>
              <Route path="/collections/:collection?">
                {(params) =>
                  plugins.isPending ? (
                    <p role="status">{t("app.opening")}</p>
                  ) : canUseLibraryTools &&
                    plugins.data?.plugins.some(supportsCollections) ? (
                    <CollectionsPage collection={params.collection} />
                  ) : (
                    <NotFound />
                  )
                }
              </Route>
              <Route path="/thinking-desk/:desk?">
                {(params) => <ThinkingDeskPage desk={params.desk} />}
              </Route>
              <Route path="/ask">
                {plugins.isPending ? (
                  <p role="status">{t("app.opening")}</p>
                ) : canAsk ? (
                  <AskPage />
                ) : (
                  <NotFound />
                )}
              </Route>
              <Route path="/drafts">
                <DraftsPage />
              </Route>
              <Route path="/search">
                <SearchPage />
              </Route>
              <Route path="/library/:view">
                {({ view }) =>
                  plugins.isPending ? (
                    <p role="status">{t("app.opening")}</p>
                  ) : canViewStats &&
                    (view === "active-pinned" ||
                      view === "active-unlabeled") ? (
                    <>
                      <button
                        className="button"
                        onClick={(event) => {
                          if (returnToSummary.current !== null) history.back();
                          else openLibraryTool("stats", event.currentTarget);
                        }}
                      >
                        {t("plugin.library-stats.name")}
                      </button>
                      <Timeline key={view} view={view} />
                    </>
                  ) : (
                    <NotFound />
                  )
                }
              </Route>
              <Route path="/archive">
                <Timeline view="archive" />
              </Route>
              <Route path="/trash">
                <Timeline view="trash" />
              </Route>
              <Route path="/l/*">
                {(params) => {
                  const label = decoded(params["*"] ?? "");
                  return label ? (
                    <Timeline key={label} label={label} />
                  ) : (
                    <NotFound />
                  );
                }}
              </Route>
              <Route path="/decisions/:noteId?">
                {({ noteId }) => (
                  <DecisionManager key={noteId} noteId={noteId} />
                )}
              </Route>
              <Route path="/v/decision-journal/journal">
                <DecisionManager />
              </Route>
              <Route path="/v/:plugin/:view">
                {(params) => (
                  <Timeline
                    key={params.plugin + "/" + params.view}
                    view={params.plugin + "/" + params.view}
                  />
                )}
              </Route>
              <Route path="/review">
                <ReviewPage />
              </Route>
              <Route path="/settings/*">
                {(params) => (
                  <SettingsPage section={params["*"]} onShowGuide={showGuide} />
                )}
              </Route>
              <Route path="/settings">
                <SettingsPage section="appearance" onShowGuide={showGuide} />
              </Route>
              <Route path="/status">
                <StatusPage />
              </Route>
              <Route>
                <NotFound />
              </Route>
            </Switch>
          </Suspense>
        </LoadBoundary>
      </main>
      {owner && activeLibraryTool && (
        <LoadBoundary
          location={location}
          onRetry={() => retryPages("LibraryDialog")}
          fallback={(tryAgain) => (
            <OverlayFailure
              tryAgain={tryAgain}
              onClose={() => setLibraryTool(null)}
              returnFocus={overlayTrigger}
            />
          )}
        >
          <Suspense fallback={null}>
            <LibraryDialog
              owner={owner}
              openView={(view) => {
                setLibraryTool(null);
                if (location === "/library/" + view) return;
                returnToSummary.current = entryDepth;
                navigate("/library/" + view);
              }}
              onClose={() => setLibraryTool(null)}
              restoreFocus={overlayTrigger}
            />
          </Suspense>
        </LoadBoundary>
      )}
      {palette && (
        <LoadBoundary
          location={location}
          onRetry={() => retryPages("Palette")}
          fallback={(tryAgain) => (
            <OverlayFailure
              tryAgain={tryAgain}
              onClose={closePalette}
              returnFocus={overlayTrigger}
            />
          )}
        >
          <Suspense fallback={null}>
            <Palette
              initialResult={commandResult}
              initialOrigin={commandOrigin}
              restoreFocus={overlayTrigger.current}
              onClose={closePalette}
              onHelp={openHelp}
              instant={instant}
              noteId={
                location.startsWith("/n/") ? location.slice(3) : undefined
              }
            />
          </Suspense>
        </LoadBoundary>
      )}{" "}
      {help && (
        <LoadBoundary
          location={location}
          onRetry={() => retryPages("KeyboardShortcuts")}
          fallback={(tryAgain) => (
            <OverlayFailure
              tryAgain={tryAgain}
              onClose={() => setHelp(false)}
              returnFocus={overlayTrigger}
            />
          )}
        >
          <Suspense fallback={null}>
            <KeyboardShortcuts
              onClose={() => setHelp(false)}
              returnFocus={overlayTrigger}
            />
          </Suspense>
        </LoadBoundary>
      )}
    </div>
  );
  return (
    <>
      {guideOpen && (
        <LoadBoundary location={location} onRetry={() => retryPages()}>
          <Suspense fallback={null}>
            <FirstRunGuide
              onSkip={() => closeGuide(false)}
              viewer={workspaceRole === "viewer"}
              onDevices={() => closeGuide(false, true)}
              onFinish={() => closeGuide(true)}
            />
          </Suspense>
        </LoadBoundary>
      )}
      {!automaticGuide && app}
    </>
  );
}
