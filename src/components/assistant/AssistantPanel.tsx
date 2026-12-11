"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { DesignScope, IconButton, ToastProvider, useDesignScope, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { useAssistantT } from "./useAssistantT";
import { useTheme } from "@/theme/ThemeProvider";
import { useNewUi } from "@/components/shell/NewUiProvider";
import { recordLabelFor } from "@/components/shell/useShell";
import { avatarLabelKey } from "@/lib/assistant/ui/avatar";
import {
  closesOnEscape,
  clampPanelWidth,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  PANEL_WIDTH_STEP,
  panelLayout,
  readPanelWidth,
  resizedWidth,
  writePanelWidth,
  type PanelLayout,
} from "@/lib/assistant/ui/panel";
import { contextFromPath, firstName, suggestionKey, suggestionsFor, type PageContext } from "@/lib/assistant/ui/thread";
import { AssistantEmptyState, AssistantPanelHeader } from "./AssistantPanelParts";
import { AssistantComposer } from "./AssistantComposer";
import { AssistantHistory } from "./AssistantHistory";
import { AssistantThread } from "./AssistantThread";
import { ASSISTANT_PANEL_ID, useAssistantUi } from "./AssistantProvider";
import { AssistantFloatingButton } from "./AssistantLauncher";
import { AssistantWatchBubble } from "./AssistantWatchBubble";
import { DeliCompanion } from "./DeliCompanion";
import { isThanks } from "@/lib/assistant/ui/deli";
import { useAssistantChat } from "./useAssistantChat";
import { useMorningBriefing } from "./useMorningBriefing";

const DOCK_ATTR = "data-assistant-dock";

function subscribeResize(fn: () => void) {
  window.addEventListener("resize", fn);
  return () => window.removeEventListener("resize", fn);
}

function useLayout(): PanelLayout {
  return useSyncExternalStore(subscribeResize, () => panelLayout(window.innerWidth), () => "overlay");
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Del Assistant's panel (AST-2). Docked on the right (360–560 px, the width remembered per user); on wide
 * screens the page shrinks beside it instead of being covered; on phones a bottom sheet. A non-modal
 * side panel like the side menu, built on the Radix dialog primitive (focus, Escape, title), modal only as
 * the phone sheet. Rendered only while ASSISTANT_V2 is on for this user.
 */
export default function AssistantPanel({ floatingFromMd = true }: { floatingFromMd?: boolean }) {
  const { theme } = useTheme();
  const { brand } = useNewUi();
  const t = useAssistantT();
  return (
    <DesignScope theme={theme === "daylight" ? "light" : "dark"} brand={brand} className="ds-scope-contents">
      <ToastProvider closeLabel={t("uiUnified.dialog.close")}>
        <PanelBody />
        <AssistantFloatingButton hideFromLg={!floatingFromMd} />
        <AssistantWatchBubble floatingButton={floatingFromMd} />
        <DeliCompanion />
      </ToastProvider>
    </DesignScope>
  );
}

function PanelBody() {
  const ui = useAssistantUi();
  const { locale } = useI18n();
  const t = useAssistantT();
  const { user, profile, can } = useAuth();
  const { toast } = useToast();
  const { portalContainer } = useDesignScope();
  const pathname = usePathname() ?? "/";
  const layout = useLayout();
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");
  const [contextOffFor, setContextOffFor] = useState<string | null>(null);
  // Voice notes transcribed on the server (OPENAI_TRANSCRIBE_API_KEY); asked once, when the panel first opens.
  const [voiceServer, setVoiceServer] = useState(false);
  const voiceAsked = useRef(false);
  const storedWidth = useMemo(() => (user ? readPanelWidth(safeStorage(), user.id) : clampPanelWidth(NaN)), [user]);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? storedWidth;
  const open = ui.panel.open;
  const view = ui.panel.view;
  const dispatchAvatar = ui.dispatchAvatar;

  const chat = useAssistantChat({ locale, onAvatar: dispatchAvatar });
  // AST-6: today's morning briefing is the first message of the day (avatar `success` when all is well).
  const onAllWell = useCallback(() => dispatchAvatar({ type: "done" }), [dispatchAvatar]);
  const morning = useMorningBriefing({ active: ui.active, open, onAllWell });

  // What the user is looking at; the server reloads the record with the user's own client (AST-1).
  const pageContext = useMemo(() => contextFromPath(pathname), [pathname]);
  const contextOn = contextOffFor !== pathname;
  const sentContext: PageContext | null = contextOn ? pageContext : null;
  const contextLabel = useMemo(() => {
    if (!open || !contextOn) return null;
    if (pageContext.recordType === "sale") {
      const number = recordLabelFor(pathname);
      return number ? t("assistant.contextSale", { number }) : t("assistant.contextSaleShort");
    }
    const title = typeof document === "undefined" ? "" : document.title.split("|")[0].trim();
    return title || t("assistant.contextPage");
  }, [open, contextOn, pageContext.recordType, pathname, t]);

  const allSuggestions = useMemo(() => suggestionsFor({ context: pageContext, can: (p) => can(p as never) }), [pageContext, can]);
  const asked = useMemo(() => new Set(chat.messages.filter((m) => m.role === "user").map((m) => m.content)), [chat.messages]);
  const chipSuggestions = useMemo(
    () =>
      chat.messages.length === 0
        ? []
        : allSuggestions
            .map((id) => ({ id, label: t(suggestionKey(id)) }))
            .filter((s) => !asked.has(s.label))
            .slice(0, 2),
    [allSuggestions, asked, chat.messages.length, t]
  );

  // Wide screens: the page makes room for the panel (the shell's layout shrinks, nothing is covered).
  useEffect(() => {
    const root = document.documentElement;
    if (open && layout === "push") {
      root.setAttribute(DOCK_ATTR, "");
      root.style.setProperty("--ds-assistant-w", `${width}px`);
    } else {
      root.removeAttribute(DOCK_ATTR);
    }
    return () => root.removeAttribute(DOCK_ATTR);
  }, [open, layout, width]);

  useEffect(() => {
    if (!open || voiceAsked.current) return;
    voiceAsked.current = true;
    fetch("/api/assistant/transcribe", { credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<{ enabled?: boolean }>) : { enabled: false }))
      .then((b) => setVoiceServer(b.enabled === true))
      .catch(() => setVoiceServer(false));
  }, [open]);

  const { playMoment } = ui;
  const send = useCallback(
    (text: string) => {
      const q = text.trim();
      if (!q || chat.streaming) return;
      if (isThanks(q)) playMoment("love");
      setDraft("");
      void chat.send(q, sentContext);
    },
    [chat, sentContext, playMoment]
  );

  // AST-5: "Why?" of a warning opens the panel with the question; it is sent once.
  const { pendingQuestion, takeQuestion } = ui;
  useEffect(() => {
    if (!open || !pendingQuestion || chat.streaming) return;
    // Sent once the panel has rendered open (a timer callback, not during the effect).
    const timer = window.setTimeout(() => {
      takeQuestion();
      send(pendingQuestion);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, pendingQuestion, chat.streaming, takeQuestion, send]);

  const newChat = () => {
    // AST-3: the finished conversation may teach the assistant a note or two (server side; nothing comes back).
    const finished = chat.conversationId;
    if (finished && chat.messages.filter((m) => m.role === "user").length >= 2) {
      void fetch("/api/assistant/learn", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: finished }) }).catch(() => undefined);
    }
    chat.reset();
    setDraft("");
    dispatchAvatar({ type: "stop" });
    ui.dispatchPanel({ type: "chat" });
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("assistant.copied"), undefined, "success");
    } catch {
      toast(t("assistant.actionFailed"), undefined, "error");
    }
  };

  // Resize handle: drag, or arrow keys when it has the focus.
  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    setDragWidth(resizedWidth(dragRef.current.w, dragRef.current.x, e.clientX));
  };
  const onPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (user) writePanelWidth(safeStorage(), user.id, width);
  };
  const onHandleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowLeft" ? PANEL_WIDTH_STEP : e.key === "ArrowRight" ? -PANEL_WIDTH_STEP : 0;
    if (!step) return;
    e.preventDefault();
    const next = clampPanelWidth(width + step);
    setDragWidth(next);
    if (user) writePanelWidth(safeStorage(), user.id, next);
  };

  const name = firstName(profile?.full_name);
  const avatarState = ui.avatar.state;
  const announce = avatarState === "thinking" || avatarState === "success" || avatarState === "alert" || avatarState === "sleeping" ? t(avatarLabelKey(avatarState)) : "";

  return (
    <RadixDialog.Root
      open={open}
      modal={layout === "sheet"}
      onOpenChange={(next) => (next ? ui.open() : ui.close())}
    >
      <RadixDialog.Portal container={portalContainer ?? undefined}>
        {layout === "sheet" ? <RadixDialog.Overlay className="ds-assistant-scrim" /> : null}
        <RadixDialog.Content
          id={ASSISTANT_PANEL_ID}
          className="ds-assistant-panel"
          data-layout={layout}
          style={{ ["--ds-assistant-w" as string]: `${width}px` }}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            composerRef.current?.focus();
          }}
          // The provider puts the focus back on the button that opened the panel.
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            // Docked, the page stays usable next to the panel; only the phone sheet closes on a tap outside.
            if (layout !== "sheet") e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (!closesOnEscape(e)) e.preventDefault();
          }}
        >
          {layout !== "sheet" ? (
            <div
              className="ds-assistant-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("assistant.resize")}
              aria-valuemin={PANEL_MIN_WIDTH}
              aria-valuemax={PANEL_MAX_WIDTH}
              aria-valuenow={width}
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onKeyDown={onHandleKey}
            />
          ) : (
            <div className="ds-assistant-grabber" aria-hidden />
          )}

          <AssistantPanelHeader
            t={t}
            avatarState={avatarState}
            title={<RadixDialog.Title className="ds-assistant-title">{view === "history" ? t("assistant.historyTitle") : t("assistant.title")}</RadixDialog.Title>}
            subtitle={view === "chat" ? contextLabel : null}
            historyOpen={view === "history"}
            onNewChat={newChat}
            onToggleHistory={() => ui.dispatchPanel({ type: view === "history" ? "chat" : "history" })}
            closeButton={
              <RadixDialog.Close asChild>
                <IconButton label={`${t("assistant.close")} (Esc)`} icon={<X className="h-5 w-5" />} side="bottom" />
              </RadixDialog.Close>
            }
          />

          <span className="sr-only" aria-live="polite">
            {announce}
          </span>

          {view === "history" ? (
            <div className="ds-assistant-body" data-assistant-scroll="">
              <AssistantHistory
                t={t}
                activeId={chat.conversationId}
                onOpen={(id) => {
                  ui.dispatchPanel({ type: "chat" });
                  void chat.load(id).then((ok) => {
                    if (!ok) toast(t("assistant.actionFailed"), undefined, "error");
                  });
                }}
                onDeletedActive={() => chat.reset()}
              />
            </div>
          ) : (
            <>
              <div className="ds-assistant-body" data-assistant-scroll="">
                {chat.loading ? (
                  <p className="ds-assistant-note" role="status">
                    {t("assistant.loadingChat")}
                  </p>
                ) : chat.messages.length === 0 && morning.message ? (
                  <>
                    <p className="ds-assistant-note">{t("assistant.insights.briefingLabel")}</p>
                    <AssistantThread
                      messages={[morning.message]}
                      t={t}
                      locale={locale}
                      busy={false}
                      onRetry={() => undefined}
                      onCopy={(text) => void copy(text)}
                      onNavigate={layout === "sheet" ? ui.close : undefined}
                    />
                  </>
                ) : chat.messages.length === 0 ? (
                  <AssistantEmptyState
                    t={t}
                    avatarState={avatarState}
                    name={name}
                    suggestions={allSuggestions.map((id) => ({ id, label: t(suggestionKey(id)) }))}
                    onSuggestion={send}
                  />
                ) : (
                  <AssistantThread
                    messages={chat.messages}
                    t={t}
                    locale={locale}
                    busy={chat.streaming}
                    onRetry={(id) => chat.retry(id, sentContext)}
                    onCopy={(text) => void copy(text)}
                    onNavigate={layout === "sheet" ? ui.close : undefined}
                  />
                )}
              </div>
              <AssistantComposer
                ref={composerRef}
                value={draft}
                onChange={setDraft}
                onSend={() => send(draft)}
                onStop={chat.stop}
                streaming={chat.streaming}
                t={t}
                locale={locale}
                contextLabel={contextLabel}
                onRemoveContext={() => {
                  setContextOffFor(pathname);
                  composerRef.current?.focus();
                }}
                suggestions={chipSuggestions}
                onSuggestion={send}
                onFocusChange={(focused) => dispatchAvatar({ type: focused ? "focus" : "blur" })}
                voiceServer={voiceServer}
              />
            </>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
