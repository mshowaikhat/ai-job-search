// The chat beside the CV: ask for any change in plain words, answer the interview, and say yes or no to each new fact.
import { useEffect, useRef, useState } from "react";
import { textLang } from "../lib/posting.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import type { ChatMessage, CvView } from "../../server/cv/model.ts";
import { problemWords, type CvActions, type Problem } from "./api.ts";

const IDEAS = ["shorter", "summary", "skills"] as const;

function Message({ message, undoes, act }: { message: ChatMessage; undoes: boolean; act: CvActions }) {
  const { t, count } = useLang();
  const { facts = [] } = message;
  const waiting = facts.some((f) => f.state === "open");
  if (message.role === "user") {
    return (
      <li className="cv-msg" data-from="user">
        <p dir="auto">{message.text}</p>
      </li>
    );
  }
  return (
    <li className="cv-msg">
      {message.text && <p dir="auto" lang={textLang(message.text)}>{message.text}</p>}
      {message.left && <p className="cv-msg-note">{t("cv.chat.left", { words: message.left.join(", ") })}</p>}
      {message.changes && (
        <p className="cv-msg-note">
          <Icon name={message.undone ? "arrow-u-up-left" : "check"} size={14} />
          {message.undone ? t("cv.chat.undone") : count("cv.chat.changed", message.changes)}
          {undoes && (
            <button type="button" className="link" onClick={() => void act.undo()} data-action="undo-message">
              {t("common.undo")}
            </button>
          )}
        </p>
      )}
      {facts.map((f, i) => (
        <div key={i} className="cv-fact" data-state={f.state}>
          <span className="cv-fact-head">{t("cv.fact.title")}</span>
          <p dir="ltr" lang="en">
            {f.line.replace(/^- /, "")}
          </p>
          <span className="cv-fact-under">
            {t("cv.fact.under")} <bdi>{f.under}</bdi>
          </span>
          {f.state === "open" ? (
            <div className="cv-fact-do">
              <Button size="sm" variant="primary" onClick={() => void act.fact(message.id, i, true)} data-action="save-fact">
                {t("cv.fact.save")}
              </Button>
              <Button size="sm" onClick={() => void act.fact(message.id, i, false)} data-action="skip-fact">
                {t("cv.fact.skip")}
              </Button>
            </div>
          ) : (
            <p className="cv-msg-note">
              <Icon name={f.state === "saved" ? "check" : "minus"} size={14} />
              {t(f.state === "saved" ? "cv.fact.saved" : "cv.fact.skipped")}
              {f.state === "skipped" && (
                <button type="button" className="link" onClick={() => void act.fact(message.id, i, true)}>
                  {t("cv.fact.saveAfter")}
                </button>
              )}
            </p>
          )}
        </div>
      ))}
      {/* One thing at a time: the next question waits for the answer about the facts above it. */}
      {message.question && !waiting && <p dir="auto" lang={textLang(message.question)}>{message.question}</p>}
    </li>
  );
}

export function Chat({ record, busy, off, problem, act }: { record: CvView | null; busy: boolean; off: boolean; problem: Problem | null; act: CvActions }) {
  const { t } = useLang();
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const messages = record?.messages ?? [];
  const last = messages.at(-1);
  const answered = last?.facts?.filter((f) => f.state !== "open").length;
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [messages.length, busy, problem, answered]);

  const closed = !record || off;
  const send = (words = text) => {
    const said = words.trim();
    if (!said || busy || closed) return;
    setText("");
    void act.say(said);
    field.current?.focus();
  };
  const failed = problem && !busy ? problemWords(problem, t) : null;
  return (
    <>
      <header className="cv-chat-head">
        <h2>{t("cv.chat.title")}</h2>
        {record?.interviewing && (
          <Button size="sm" icon="stop" onClick={() => void act.stop()} data-action="stop-interview">
            {t("cv.interview.stop")}
          </Button>
        )}
      </header>
      <Scroll ref={box}>
        <ul className="cv-msgs" aria-live="polite">
          {messages.length === 0 && (
            <li className="cv-msg">
              <p>{t("cv.chat.hello")}</p>
            </li>
          )}
          {messages.map((m) => (
            <Message key={m.id} message={m} undoes={record!.undoes === m.id} act={act} />
          ))}
          {busy && (
            <li className="cv-msg">
              <p className="cv-msg-note">
                <Icon name="circle-notch" size={14} className="spin" />
                {t("cv.chat.thinking")}
              </p>
            </li>
          )}
          {failed && (
            <li className="cv-msg" role="alert">
              <p className="cv-msg-note" data-tone="error">
                {failed.text}
              </p>
              {failed.said && <p className="cv-msg-note">{failed.said}</p>}
              <div>
                <Button size="sm" onClick={() => void act.say("")}>
                  {t("common.retry")}
                </Button>
              </div>
            </li>
          )}
        </ul>
        {messages.length === 0 && !busy && !closed && (
          <div className="cv-ideas">
            <Button size="sm" icon="sparkle" onClick={() => void act.interview()}>
              {t("cv.interview")}
            </Button>
            {IDEAS.map((k) => (
              <Button key={k} size="sm" onClick={() => send(t(`cv.chat.idea.${k}`))}>
                {t(`cv.chat.idea.${k}`)}
              </Button>
            ))}
          </div>
        )}
      </Scroll>
      <form
        className="cv-say"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={field}
          className="input"
          dir={text ? "auto" : undefined}
          rows={1}
          value={text}
          maxLength={4000}
          disabled={closed}
          placeholder={t("cv.chat.placeholder")}
          aria-label={t("cv.chat.placeholder")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
        />
        <IconButton icon="arrow-up" label={t("cv.chat.send")} tip="top" disabled={!text.trim() || busy || closed} onClick={() => send()} />
      </form>
    </>
  );
}
