"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  Layers,
  Lock,
  MonitorPlay,
  Pause,
  Play,
  Presentation,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  ARCH_STAGES,
  COMPARISON_ROWS,
  LIVE_SANDBOX_STEPS,
  QA_BACKUPS,
  TOUR_CHAPTERS,
} from "@/components/pitch/pitchData";

type PitchMode = "tour" | "deck" | "live";

const STEP_DURATION_MS = 12000;

export default function PitchPage() {
  const [mode, setMode] = useState<PitchMode>("tour");
  const [slideIdx, setSlideIdx] = useState(0); // 0..5 = slides 1..6, 6 = Q&A B1-B5
  const [selectedArch, setSelectedArch] = useState(2); // 0..4 (default: Расчёт + Память)
  const [activeQa, setActiveQa] = useState("B1");

  // Interactive Tour ("Guided Recording") state
  const [chapterIdx, setChapterIdx] = useState(0);
  const [activeHotspotId, setActiveHotspotId] = useState<number>(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [voiceOn, setVoiceOn] = useState(false);

  // Interactive "/" slash-invoice mini-simulator inside Tour Chapter 5
  const [simClient, setSimClient] = useState<"petr" | "anna">("petr");
  const [simApproved, setSimApproved] = useState(false);

  // Live backend status check (read-only)
  const [liveStatus, setLiveStatus] = useState<{
    ok: boolean;
    memoryBackend: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/v1/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setLiveStatus({
          ok: data.status === "ok",
          memoryBackend: String(data.memory_backend || "dagger").toUpperCase(),
        });
      })
      .catch(() => {
        if (active) setLiveStatus({ ok: false, memoryBackend: "DAGGER" });
      });
    return () => {
      active = false;
    };
  }, []);

  const currentChapter = TOUR_CHAPTERS[chapterIdx] ?? TOUR_CHAPTERS[0];
  const currentHotspot =
    currentChapter.hotspots.find((h) => h.id === activeHotspotId) ??
    currentChapter.hotspots[0];

  // Stop speech when leaving or toggling voice off
  const stopSpeech = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  // Optional Russian Web Speech narration for current tour chapter
  useEffect(() => {
    if (mode !== "tour" || !voiceOn || !isPlaying) {
      stopSpeech();
      return;
    }
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(currentChapter.narration);
    utter.lang = "ru-RU";
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
    return () => {
      window.speechSynthesis.cancel();
    };
  }, [mode, voiceOn, isPlaying, chapterIdx, currentChapter.narration, stopSpeech]);

  // Smooth auto-play timer for Interactive Guided Tour
  useEffect(() => {
    if (mode !== "tour" || !isPlaying) return;
    const tickMs = 100;
    const stepInc = (tickMs / STEP_DURATION_MS) * 100;
    const timer = window.setInterval(() => {
      setProgressPct((prev) => {
        const next = prev + stepInc;
        // Cycle highlighted hotspot smoothly across thirds of the chapter
        if (next >= 33 && next < 66) {
          setActiveHotspotId(2);
        } else if (next >= 66) {
          setActiveHotspotId(3);
        }
        if (next >= 100) {
          if (chapterIdx < TOUR_CHAPTERS.length - 1) {
            setChapterIdx((c) => c + 1);
            setActiveHotspotId(1);
            return 0;
          }
          setIsPlaying(false);
          return 100;
        }
        return next;
      });
    }, tickMs);
    return () => window.clearInterval(timer);
  }, [mode, isPlaying, chapterIdx]);

  // Keyboard navigation for slides & tour
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (mode === "deck") {
        if (e.key === "ArrowRight") setSlideIdx((s) => Math.min(6, s + 1));
        if (e.key === "ArrowLeft") setSlideIdx((s) => Math.max(0, s - 1));
      } else if (mode === "tour") {
        if (e.key === "ArrowRight") {
          setChapterIdx((c) => Math.min(TOUR_CHAPTERS.length - 1, c + 1));
          setActiveHotspotId(1);
          setProgressPct(0);
        }
        if (e.key === "ArrowLeft") {
          setChapterIdx((c) => Math.max(0, c - 1));
          setActiveHotspotId(1);
          setProgressPct(0);
        }
        if (e.key === " ") {
          e.preventDefault();
          setIsPlaying((p) => !p);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  const selectChapter = (idx: number) => {
    setChapterIdx(idx);
    setActiveHotspotId(1);
    setProgressPct(0);
  };

  const togglePlay = () => {
    if (!isPlaying && chapterIdx === TOUR_CHAPTERS.length - 1 && progressPct >= 99) {
      setChapterIdx(0);
      setActiveHotspotId(1);
      setProgressPct(0);
    }
    setIsPlaying((p) => !p);
  };

  const startAutoTourFromDeck = () => {
    setMode("tour");
    setChapterIdx(0);
    setActiveHotspotId(1);
    setProgressPct(0);
    setIsPlaying(true);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Presenter Control Bar */}
      <header className="sticky top-0 z-30 bg-slate-950 text-white border-b border-slate-800/90">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          {/* Brand + Live Prod Status */}
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/"
              className="flex items-center gap-2.5 group shrink-0"
              title="Перейти в живой сервис YooCFO Agent"
            >
              <span className="w-8 h-8 rounded-lg bg-blue-600 text-white font-display font-bold text-xs inline-flex items-center justify-center shadow-sm">
                YC
              </span>
              <div className="hidden sm:block leading-tight">
                <div className="font-display font-bold text-sm text-white group-hover:text-blue-300 transition">
                  YooCFO Agent
                </div>
                <div className="text-[10px] text-slate-400">
                  Трек 2 «Интегратор» · Интерактивная презентация
                </div>
              </div>
            </Link>

            <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold whitespace-nowrap shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {liveStatus?.ok
                ? `LIVE · #1550007 · ${liveStatus.memoryBackend}`
                : "LIVE · yoocfo.dagger.su"}
            </span>
          </div>

          {/* 3-Mode Switcher */}
          <nav
            aria-label="Режимы презентации"
            className="inline-flex rounded-xl bg-slate-900 border border-slate-800 p-1 text-xs"
          >
            <button
              type="button"
              onClick={() => setMode("tour")}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap ${
                mode === "tour"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <MonitorPlay className="w-3.5 h-3.5" />
              <span>Интерактивный тур</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                stopSpeech();
                setMode("deck");
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap ${
                mode === "deck"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <Presentation className="w-3.5 h-3.5" />
              <span>Слайды (1–6 + Q&A)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                stopSpeech();
                setMode("live");
              }}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap ${
                mode === "live"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Живой сайт (Live)</span>
              <span className="md:hidden">Live</span>
            </button>
          </nav>

          {/* Right Quick Links */}
          <div className="flex items-center gap-2 shrink-0">
            <a
              href="/pitch-assets/YooCFO_Pitch_Deck_Track2.pptx"
              download="YooCFO_Pitch_Deck_Track2.pptx"
              className="h-8 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap"
              title="Скачать классическую презентацию PowerPoint"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span className="hidden sm:inline">PPTX</span>
            </a>
            <Link
              href="/"
              target="_blank"
              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap"
            >
              <span className="hidden sm:inline">Открыть стенд</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* =================================================================== */}
      {/* MODE 1: INTERACTIVE GUIDED WALKTHROUGH ("ЗАПИСЬ ТУРА ПО ШАГАМ")      */}
      {/* =================================================================== */}
      {mode === "tour" && (
        <main className="flex-1 max-w-[1380px] w-full mx-auto px-4 sm:px-6 py-4 space-y-4">
          {/* Player Controls + 5 Chapter Timeline */}
          <div className="card-surface p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
                className="h-9 px-3.5 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? "Пауза" : "Авто-тур (3 мин)"}
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextVoice = !voiceOn;
                  setVoiceOn(nextVoice);
                  if (nextVoice && !isPlaying) setIsPlaying(true);
                  if (!nextVoice) stopSpeech();
                }}
                className={`h-9 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap ${
                  voiceOn
                    ? "bg-blue-50 border-blue-200 text-blue-800"
                    : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
                title="Включить голосовое объяснение шагов в браузере (ru-RU)"
              >
                {voiceOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{voiceOn ? "Озвучка вкл" : "Озвучка"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  stopSpeech();
                  selectChapter(0);
                }}
                aria-label="Сначала"
                title="Сбросить тур в начало"
                className="h-9 w-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 inline-flex items-center justify-center"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* 5 Interactive Chapter Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {TOUR_CHAPTERS.map((ch, idx) => {
                const active = idx === chapterIdx;
                const done = idx < chapterIdx;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => selectChapter(idx)}
                    className={`relative overflow-hidden px-3 py-1.5 rounded-lg border text-xs font-semibold transition inline-flex items-center gap-1.5 ${
                      active
                        ? "bg-slate-900 border-slate-900 text-white shadow-xs"
                        : done
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <span className="tabular-nums opacity-75">{ch.stepNum}.</span>
                    <span>{ch.screenName}</span>
                    {active && isPlaying && (
                      <span
                        className="absolute bottom-0 left-0 h-0.5 bg-blue-400 transition-all duration-100"
                        style={{ width: `${progressPct}%` }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Interactive Screenshot Stage + Side Narrator & Hotspots */}
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_390px] gap-4 items-start">
            {/* Left: Real Live Screenshot with Pulsing Interactive Hotspot Beacons */}
            <div className="card-surface overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                  </span>
                  <span className="font-mono text-[11px] text-slate-300 bg-slate-800 px-2.5 py-0.5 rounded-md">
                    https://yoocfo.dagger.su · {currentChapter.screenName}
                  </span>
                </div>
                <span className="text-[11px] text-blue-300 font-semibold tabular-nums">
                  Шаг {currentChapter.stepNum} / {TOUR_CHAPTERS.length} · {currentChapter.timeLabel}
                </span>
              </div>

              {/* Screenshot Container with exact 16:10 hotspot coordinate space */}
              <div className="relative w-full aspect-[16/10] bg-slate-950 select-none overflow-hidden">
                <img
                  src={currentChapter.image}
                  alt={currentChapter.title}
                  className="w-full h-full object-cover"
                />

                {/* Pulsing Interactive Hotspot Pins */}
                {currentChapter.hotspots.map((spot) => {
                  const isActive = spot.id === currentHotspot.id;
                  return (
                    <button
                      key={spot.id}
                      type="button"
                      onClick={() => setActiveHotspotId(spot.id)}
                      aria-label={`Пояснение ${spot.id}: ${spot.label}`}
                      style={{ left: `${spot.xPct}%`, top: `${spot.yPct}%` }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 z-10 flex items-center justify-center rounded-full font-bold text-xs transition-transform ${
                        isActive
                          ? "w-9 h-9 bg-blue-600 text-white ring-4 ring-blue-500/40 scale-110 shadow-xl"
                          : "w-7 h-7 bg-slate-900/90 text-white border-2 border-white hover:scale-110 shadow-lg"
                      }`}
                    >
                      {isActive && (
                        <span className="absolute inset-0 rounded-full bg-blue-500 animate-ping opacity-35" />
                      )}
                      <span className="relative">{spot.id}</span>
                    </button>
                  );
                })}
              </div>

              {/* Active Hotspot Floating Caption Bar */}
              <div className="px-4 py-3 bg-blue-50/90 border-t border-blue-200/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                    {currentHotspot.id}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900">{currentHotspot.label}</div>
                    <div className="text-xs text-slate-700 leading-relaxed">
                      {currentHotspot.detail}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {currentChapter.hotspots.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => setActiveHotspotId(h.id)}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition ${
                        h.id === currentHotspot.id
                          ? "bg-blue-600 text-white"
                          : "bg-white border border-blue-200 text-blue-800 hover:bg-blue-100"
                      }`}
                    >
                      Точка {h.id}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Step Explanation, Narration Script, Hotspots List & Mini Simulator */}
            <div className="space-y-3.5">
              <div className="card-surface p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-800 text-[11px] font-bold">
                    {currentChapter.timeLabel} · {currentChapter.screenName}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={chapterIdx === 0}
                      onClick={() => selectChapter(chapterIdx - 1)}
                      aria-label="Предыдущий шаг"
                      className="h-7 w-7 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-35 inline-flex items-center justify-center"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={chapterIdx === TOUR_CHAPTERS.length - 1}
                      onClick={() => selectChapter(chapterIdx + 1)}
                      aria-label="Следующий шаг"
                      className="h-7 w-7 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-35 inline-flex items-center justify-center"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <h1 className="font-display font-bold text-base text-slate-900 leading-snug">
                    {currentChapter.title}
                  </h1>
                  <p className="text-xs text-slate-500 mt-1">{currentChapter.subtitle}</p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {currentChapter.badges.map((b) => (
                    <span
                      key={b}
                      className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold"
                    >
                      {b}
                    </span>
                  ))}
                </div>

                {/* Narrator Transcript Box */}
                <div className="rounded-xl bg-slate-50 border border-slate-200/90 p-3 text-xs text-slate-700 leading-relaxed">
                  <div className="text-[10px] uppercase tracking-wider font-bold text-slate-500 mb-1">
                    Объяснение шага (что происходит на экране)
                  </div>
                  {currentChapter.narration}
                </div>

                {/* Clickable Hotspots Index */}
                <div className="space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider font-bold text-slate-500">
                    Нажмите точку на скриншоте или ниже:
                  </div>
                  {currentChapter.hotspots.map((spot) => {
                    const active = spot.id === currentHotspot.id;
                    return (
                      <button
                        key={spot.id}
                        type="button"
                        onClick={() => setActiveHotspotId(spot.id)}
                        className={`w-full text-left px-3 py-2 rounded-xl border transition flex items-center gap-2.5 ${
                          active
                            ? "bg-blue-50/90 border-blue-300 text-slate-900"
                            : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-full text-[11px] font-bold inline-flex items-center justify-center shrink-0 ${
                            active ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {spot.id}
                        </span>
                        <span className="text-xs font-semibold truncate">{spot.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Interactive Mini-Demo on Chapter 5 (or Quick Live CTA on Chapters 1-4) */}
              {currentChapter.id === "ai-chat" ? (
                <div className="card-surface p-4 space-y-2.5 border-emerald-200 bg-emerald-50/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-emerald-900">
                      Интерактив: как работает «Выстави счёт /»
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      DAGGER v3.4.0
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSimClient("petr");
                        setSimApproved(false);
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                        simClient === "petr"
                          ? "bg-slate-900 border-slate-900 text-white"
                          : "bg-white border-slate-200 text-slate-700"
                      }`}
                    >
                      /Пётр Волков
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSimClient("anna");
                        setSimApproved(false);
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                        simClient === "anna"
                          ? "bg-slate-900 border-slate-900 text-white"
                          : "bg-white border-slate-200 text-slate-700"
                      }`}
                    >
                      /Анна Соколова (VIP)
                    </button>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-[11px] space-y-1">
                    {simClient === "petr" ? (
                      <>
                        <div className="font-semibold text-slate-900">
                          Пётр Волков · 38 500 ₽ →{" "}
                          <span className="text-emerald-700">36 575 ₽ (скидка 5%)</span>
                        </div>
                        <div className="text-slate-600">
                          DAGGER: есть просрочка/отмена → предложена макс. скидка 5% и прошлое
                          назначение «Оплата курса Python Pro».
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="font-semibold text-slate-900">
                          Анна Соколова (VIP) · 65 000 ₽ →{" "}
                          <span className="text-blue-700">65 000 ₽ (скидка 0%)</span>
                        </div>
                        <div className="text-slate-600">
                          DAGGER: платит исправно и вовремя → скидка НЕ нужна, сохраняем маржу!
                        </div>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSimApproved(true)}
                    className={`w-full h-8 rounded-lg text-xs font-semibold transition ${
                      simApproved
                        ? "bg-emerald-600 text-white"
                        : "bg-blue-600 hover:bg-blue-700 text-white"
                    }`}
                  >
                    {simApproved
                      ? "✓ Счёт создан через MCP ЮKassa (54-ФЗ)"
                      : "Согласен — выставить счёт (HITL)"}
                  </button>
                </div>
              ) : (
                <div className="card-surface p-4 flex items-center justify-between gap-3 bg-slate-900 text-white">
                  <div className="min-w-0">
                    <div className="text-xs font-bold">Хотите покликать сами?</div>
                    <div className="text-[11px] text-slate-300 mt-0.5">
                      Переключитесь на вкладку «Живой сайт» — реальный магазин #1550007.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      stopSpeech();
                      setMode("live");
                    }}
                    className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    Открыть Live →
                  </button>
                </div>
              )}
            </div>
          </div>
        </main>
      )}

      {/* =================================================================== */}
      {/* MODE 2: INTERACTIVE WEB SLIDE DECK (SLIDES 1–6 + Q&A B1–B5)          */}
      {/* =================================================================== */}
      {mode === "deck" && (
        <main className="flex-1 max-w-[1280px] w-full mx-auto px-4 sm:px-6 py-5 flex flex-col gap-4">
          {/* Slide Navigation Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                "1. Титул",
                "2. Проблема",
                "3. Архитектура",
                "4. Живое демо",
                "5. Метрики",
                "6. Запуск и QR",
                "Q&A (B1–B5)",
              ].map((label, idx) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setSlideIdx(idx)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                    slideIdx === idx
                      ? "bg-slate-900 border-slate-900 text-white shadow-xs"
                      : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <span className="hidden sm:inline">Клавиши ← →</span>
              <button
                type="button"
                disabled={slideIdx === 0}
                onClick={() => setSlideIdx((s) => Math.max(0, s - 1))}
                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-35 inline-flex items-center gap-1 font-medium text-slate-700"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Назад
              </button>
              <button
                type="button"
                disabled={slideIdx === 6}
                onClick={() => setSlideIdx((s) => Math.min(6, s + 1))}
                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-35 inline-flex items-center gap-1 font-medium text-slate-700"
              >
                Далее <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Slide Canvas */}
          <div className="card-surface overflow-hidden min-h-[580px] flex flex-col">
            {/* SLIDE 1 — HERO */}
            {slideIdx === 0 && (
              <div className="flex-1 bg-slate-950 text-white p-8 sm:p-12 flex flex-col justify-between relative overflow-hidden">
                <div className="absolute left-0 top-0 bottom-0 w-2 bg-blue-600" />
                <div className="space-y-6 max-w-4xl">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="px-3.5 py-1.5 rounded-full bg-blue-600 text-white text-xs font-bold tracking-wide">
                      ТРЕК 2 · «ИНТЕГРАТОР»
                    </span>
                    <span className="px-3.5 py-1.5 rounded-full bg-slate-900 border border-slate-700 text-emerald-300 text-xs font-semibold">
                      LIVE: yoocfo.dagger.su · Магазин #1550007 · 9/9 MCP
                    </span>
                  </div>

                  <div>
                    <h1 className="font-display font-bold text-4xl sm:text-5xl tracking-tight text-white">
                      YooCFO Agent
                    </h1>
                    <p className="mt-4 text-lg sm:text-xl text-slate-300 leading-relaxed">
                      AI-казначей для клиентов ЮKassa: защищает от кассовых разрывов и возвращает
                      потерянные оплаты через MCP ЮKassa
                    </p>
                    <p className="mt-3 text-sm sm:text-base font-semibold text-blue-300">
                      Новые клиенты подключаются за 60 секунд без разработки — с собственной
                      когнитивной памятью бизнеса (DAGGER v3.4.0)
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={startAutoTourFromDeck}
                      className="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-lg transition"
                    >
                      <Play className="w-4 h-4" />
                      Запустить интерактивный тур (3 мин)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSlideIdx(1)}
                      className="h-10 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-semibold inline-flex items-center gap-2 transition"
                    >
                      Листать слайды <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-8">
                  {[
                    ["60 сек", "Подключение любого магазина ЮKassa без строчки кода"],
                    ["2.4 сек", "Готовый ДДС и прогноз на 14 дней вместо ~4 часов ручного Excel"],
                    ["0% ошибок ИИ", "Вся математика в Decimal-коде, деньги — только после «Одобрить»"],
                  ].map(([num, cap]) => (
                    <div
                      key={num}
                      className="rounded-xl bg-slate-900/90 border border-slate-800 p-5"
                    >
                      <div className="text-2xl font-bold text-white tabular-nums">{num}</div>
                      <div className="mt-1.5 text-xs text-slate-400 leading-relaxed">{cap}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SLIDE 2 — PROBLEM & ICP */}
            {slideIdx === 1 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                    Слайд 2 · Проблема и ЦА (0:15–0:35)
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                    Где малый бизнес на ЮKassa теряет деньги и время
                  </h2>
                </div>

                <div className="rounded-xl bg-blue-50 border border-blue-200 px-4 py-3 text-sm font-medium text-slate-900">
                  <strong>Для кого:</strong> малый и средний бизнес на ЮKassa (онлайн-школы, SaaS,
                  B2B-услуги, магазины) и веб-интеграторы, которым нужен финансовый помощник без
                  дорогой ERP.
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {[
                    {
                      badge: "3–4 часа / нед",
                      title: "1. Ручной ДДС и разрывы",
                      border: "border-t-rose-500",
                      pill: "bg-rose-50 text-rose-700",
                      items: [
                        "Устаревший Excel: таблицы собираются вручную и устаревают к вечеру.",
                        "Поздняя тревога: нехватку денег на налоги и ФОТ замечают за 1–2 дня.",
                        "Страх вывести лишнее: непонятно, сколько реально можно забрать сегодня.",
                      ],
                    },
                    {
                      badge: "−2…5% маржи",
                      title: "2. Скидки «всем подряд»",
                      border: "border-t-amber-500",
                      pill: "bg-amber-50 text-amber-800",
                      items: [
                        "Потеря прибыли: перед разрывом дают скидку даже тем, кто всегда платит вовремя.",
                        "Нет памяти бизнеса: привычки клиентов и правила директора держатся в голове.",
                        "Повторные ошибки: каждый месяц условия счетов подбираются заново.",
                      ],
                    },
                    {
                      badge: "2.8% → 0.7% СБП",
                      title: "3. Потерянные отказы",
                      border: "border-t-blue-600",
                      pill: "bg-blue-50 text-blue-700",
                      items: [
                        "Зависшие оплаты: сбой 3-D Secure или просроченная карта — покупка сорвалась.",
                        "Медленная реакция: менеджер видит отказ через 2–3 дня, когда клиент уже ушёл.",
                        "Лишняя комиссия: перевод чека на СБП спасает оплату и экономит 2.1 п.п.",
                      ],
                    },
                  ].map((card) => (
                    <div
                      key={card.title}
                      className={`card-surface p-5 border-t-4 ${card.border} space-y-3`}
                    >
                      <span
                        className={`inline-block px-2.5 py-1 rounded-full text-xs font-bold ${card.pill}`}
                      >
                        {card.badge}
                      </span>
                      <h3 className="font-display font-bold text-base text-slate-900">
                        {card.title}
                      </h3>
                      <ul className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
                        {card.items.map((it) => (
                          <li key={it} className="flex gap-2">
                            <span className="text-slate-400">•</span>
                            <span>{it}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SLIDE 3 — INTERACTIVE ARCHITECTURE & AUTONOMY BOUNDARY */}
            {slideIdx === 2 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                    Слайд 3 · Архитектура и граница автономности (0:35–1:05)
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                    ИИ-помощник + точный расчёт + Когнитивная память (DAGGER)
                  </h2>
                </div>

                {/* Clickable 5-Stage Pipeline */}
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {ARCH_STAGES.map((st, idx) => {
                      const active = idx === selectedArch;
                      const bgMap = {
                        navy: "bg-slate-900 text-white",
                        blue: "bg-blue-600 text-white",
                        green: "bg-emerald-600 text-white",
                        slate: "bg-slate-800 text-white",
                        amber: "bg-amber-600 text-white",
                      };
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setSelectedArch(idx)}
                          className={`rounded-xl p-3.5 text-left transition ${bgMap[st.tone]} ${
                            active
                              ? "ring-2 ring-offset-2 ring-blue-500 scale-[1.02] shadow-md"
                              : "opacity-85 hover:opacity-100"
                          }`}
                        >
                          <div className="text-xs font-bold">{st.title}</div>
                          <div className="text-[11px] opacity-90 mt-1 leading-snug">{st.short}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Interactive Stage Inspector */}
                  <div className="rounded-xl bg-white border border-blue-200 px-4 py-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-blue-700 inline-flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5" />
                        {ARCH_STAGES[selectedArch].detailTitle}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
                        {ARCH_STAGES[selectedArch].detailPoints.map((pt) => (
                          <div
                            key={pt}
                            className="text-xs text-slate-700 bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-100"
                          >
                            {pt}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Autonomous vs HITL Split */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="card-surface overflow-hidden border-emerald-200">
                    <div className="px-4 py-2.5 bg-emerald-50 border-b border-emerald-200 text-xs font-bold text-emerald-800 inline-flex w-full items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      АГЕНТ ДЕЛАЕТ САМ (автономно в фоне)
                    </div>
                    <ul className="p-4 space-y-2.5 text-xs text-slate-700 leading-relaxed">
                      <li>
                        <strong>Собирает данные из ЮKassa:</strong> забирает платежи, возвраты и
                        статусы через MCP.
                      </li>
                      <li>
                        <strong>Считает прогноз без ошибок ИИ:</strong> детерминированный Decimal
                        строит ДДС и календарь на 14 дней.
                      </li>
                      <li>
                        <strong>Ищет риски и срывы оплат:</strong> заранее видит кассовый разрыв и
                        отменённые оплаты карт.
                      </li>
                      <li>
                        <strong>Помнит правила бизнеса:</strong> нативный DAGGER v3.4.0 знает
                        дисциплину клиентов и готовит черновики.
                      </li>
                    </ul>
                  </div>

                  <div className="card-surface overflow-hidden border-amber-200">
                    <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 text-xs font-bold text-amber-800 inline-flex w-full items-center gap-1.5">
                      <Lock className="w-4 h-4" />
                      ТОЛЬКО ПОСЛЕ ОДОБРЕНИЯ ЧЕЛОВЕКОМ (HITL)
                    </div>
                    <ul className="p-4 space-y-2.5 text-xs text-slate-700 leading-relaxed">
                      <li>
                        <strong>Выставление счёта и ссылки:</strong> вызов create_invoice идёт
                        только после клика «Одобрить».
                      </li>
                      <li>
                        <strong>Перевод отказов на СБП:</strong> владелец видит сумму и клиента
                        перед отправкой новой ссылки.
                      </li>
                      <li>
                        <strong>Возвраты, чеки 54-ФЗ и автоплатежи:</strong> строго после клика и
                        проверки лимитов PolicyGuard.
                      </li>
                      <li>
                        <strong>Защита от критичных ошибок:</strong> ФОТ и налоги заблокированы от
                        переноса; скидка ограничена 5%.
                      </li>
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {/* SLIDE 4 — LIVE DEMO STEPS + REAL SCREENSHOTS */}
            {slideIdx === 3 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                      Слайд 4 · Живая демонстрация (1:05–2:40)
                    </div>
                    <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                      Живой прод yoocfo.dagger.su: разрыв, /счёт и 2-й клиент
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={startAutoTourFromDeck}
                    className="h-9 px-3.5 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Открыть интерактивный тур
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px] gap-4">
                  <div className="space-y-2.5">
                    {[
                      [
                        "1:05–1:20",
                        "1. Обзор кассы и Календарь",
                        "Баланс 426 000 ₽, но 10–12 дек. списания −458 000 ₽ (ФОТ −420k, серверы −38k) пробивают резерв 50k. ФОТ защищён PolicyGuard.",
                      ],
                      [
                        "1:20–1:50",
                        "2. AI-чат + команда «/» и DAGGER",
                        "Пишем «Выстави счёт /Пётр Волков» → автоподсказка клиента, назначение и скидка 5% из живого DAGGER v3.4.0 → карточка HITL в чате.",
                      ],
                      [
                        "1:50–2:10",
                        "3. MCP ЮKassa (9/9) + чек 54-ФЗ",
                        "Клик «Согласен» → живой create_invoice в mcp.yookassa.ru/hackathon (#1550007), реальная ссылка оплаты (ключи скрыты в Inspector).",
                      ],
                      [
                        "2:10–2:25",
                        "4. Спасение отказов на СБП",
                        "Сорвавшиеся оплаты карт → СБП-дожим в 1 клик (+65 000 ₽ уже спасено в магазине, комиссия 0.7% вместо 2.8%).",
                      ],
                      [
                        "2:25–2:40",
                        "5. Новый клиент за 60 сек",
                        "«+ Подключить новую кассу» (4 поля, без кода) — переключение на 2-й магазин с изолированной БД и своей памятью DAGGER.",
                      ],
                    ].map(([time, title, desc], idx) => (
                      <div
                        key={title}
                        onClick={() => {
                          setMode("tour");
                          selectChapter(idx);
                        }}
                        className="card-surface card-surface-hover p-3.5 flex items-start gap-3 cursor-pointer"
                      >
                        <span className="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-[11px] font-bold tabular-nums shrink-0">
                          {time}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900">{title}</div>
                          <div className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                            {desc}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={() => {
                        setMode("tour");
                        selectChapter(0);
                      }}
                      className="card-surface card-surface-hover p-2 text-left w-full group"
                    >
                      <div className="text-[11px] font-bold text-slate-900 px-1 pb-1.5 flex justify-between">
                        <span>Обзор кассы · 9/9 MCP · DAGGER</span>
                        <span className="text-blue-600 group-hover:underline">Открыть тур →</span>
                      </div>
                      <img
                        src="/pitch-assets/prod_overview.png"
                        alt="Обзор кассы"
                        className="w-full rounded-lg border border-slate-200 aspect-[16/10] object-cover"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode("tour");
                        selectChapter(4);
                      }}
                      className="card-surface card-surface-hover p-2 text-left w-full group"
                    >
                      <div className="text-[11px] font-bold text-slate-900 px-1 pb-1.5 flex justify-between">
                        <span>AI-казначей · GigaChat-3-Ultra + Tool Trace</span>
                        <span className="text-emerald-700 group-hover:underline">
                          Открыть тур →
                        </span>
                      </div>
                      <img
                        src="/pitch-assets/prod_ai_chat.png"
                        alt="AI-казначей"
                        className="w-full rounded-lg border border-slate-200 aspect-[16/10] object-cover"
                      />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* SLIDE 5 — METRICS TABLE */}
            {slideIdx === 4 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                    Слайд 5 · Измеримая польза (2:40–2:53)
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                    Человек вручную в Excel vs YooCFO Agent: конкретные цифры
                  </h2>
                </div>

                <div className="card-surface overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-white">
                        <th className="py-3.5 px-4 font-bold">Задача бизнеса</th>
                        <th className="py-3.5 px-4 font-bold">Вручную (как сейчас)</th>
                        <th className="py-3.5 px-4 font-bold">С YooCFO Agent</th>
                        <th className="py-3.5 px-4 font-bold">Польза для компании</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {COMPARISON_ROWS.map((row) => (
                        <tr key={row.task} className="hover:bg-slate-50">
                          <td className="py-3.5 px-4 font-bold text-slate-900">{row.task}</td>
                          <td className="py-3.5 px-4 text-rose-600 font-medium">{row.manual}</td>
                          <td className="py-3.5 px-4 text-emerald-700 font-bold">{row.agent}</td>
                          <td className="py-3.5 px-4 text-slate-600">{row.benefit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                    Живой прод-стенд и замеры (yoocfo.dagger.su · 6 декабря):
                  </div>
                  <p className="text-xs text-slate-800 leading-relaxed">
                    Реальный хакатонный магазин ЮKassa #1550007 (mcp.yookassa.ru/hackathon, 9/9
                    инструментов, чеки 54-ФЗ), горизонт 14 дней, обязательства −458 000 ₽ с пиковым
                    пробоем резерва 12 дек. Факт замеров на проде: Decimal-движок за 4–6 мс,
                    нативная память DAGGER v3.4.0 (AES-256-GCM) за ~86 мс, GigaChat-3-Ultra, 40/40
                    зелёных автотестов pytest.
                  </p>
                </div>
              </div>
            )}

            {/* SLIDE 6 — SCALING, MCP GATEWAY & DUAL QR CODES */}
            {slideIdx === 5 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                    Слайд 6 · Запуск и масштабирование (2:53–3:00)
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                    Одно решение для сотен клиентов ЮKassa без разработки
                  </h2>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px] gap-4">
                  <div className="space-y-4">
                    <div className="card-surface p-5 space-y-3">
                      <h3 className="font-display font-bold text-base text-slate-900">
                        Как подключается новый клиент (всего 60 секунд):
                      </h3>
                      <ul className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
                        <li>
                          <strong>1. Данные магазина:</strong> название, ShopID и MCP-токен ЮKassa
                          (сразу шифруется на сервере).
                        </li>
                        <li>
                          <strong>2. Лимиты безопасности:</strong> резерв (напр. 50 000 ₽), лимит 1
                          операции и макс. скидка (до 5%).
                        </li>
                        <li>
                          <strong>3. Полная изоляция:</strong> свои данные и своя Когнитивная
                          память (DAGGER) — без пересечений.
                        </li>
                        <li>
                          <strong>4. Опционально свой ИИ:</strong> крупный клиент может указать
                          собственный ключ GigaChat.
                        </li>
                      </ul>
                    </div>

                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-5 space-y-2">
                      <div className="text-sm font-bold text-emerald-800 inline-flex items-center gap-1.5">
                        <Layers className="w-4 h-4" />
                        Подключение к корпоративным AI-платформам (MCP-шлюз)
                      </div>
                      <p className="text-xs text-slate-800 leading-relaxed">
                        YooCFO работает не только в браузере: встроенный защищённый MCP-шлюз
                        позволяет финансовому директору вызывать казначея напрямую из Cursor, Claude
                        или корпоративного чата с теми же лимитами безопасности.
                      </p>
                    </div>
                  </div>

                  {/* Right Navy QR Card */}
                  <div className="rounded-2xl bg-slate-950 text-white p-5 flex flex-col justify-between gap-4">
                    <div className="text-center font-display font-bold text-base">
                      Попробуйте прямо сейчас
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <a
                        href="https://yoocfo.dagger.su/"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-xl bg-white p-3 text-center hover:ring-2 hover:ring-emerald-400 transition"
                      >
                        <span className="inline-block px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                          LIVE DEMO
                        </span>
                        <img
                          src="/pitch-assets/qr_live_demo.png"
                          alt="QR Live Demo yoocfo.dagger.su"
                          className="w-full aspect-square object-contain my-2"
                        />
                        <div className="text-[11px] font-bold text-slate-900">
                          yoocfo.dagger.su
                        </div>
                      </a>
                      <a
                        href="https://github.com/Kriptomeen/yoocfo-agent"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-xl bg-white p-3 text-center hover:ring-2 hover:ring-blue-400 transition"
                      >
                        <span className="inline-block px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10px] font-bold">
                          GITHUB КОД
                        </span>
                        <img
                          src="/pitch-assets/qr_github.png"
                          alt="QR GitHub Kriptomeen/yoocfo-agent"
                          className="w-full aspect-square object-contain my-2"
                        />
                        <div className="text-[11px] font-bold text-slate-900 truncate">
                          Kriptomeen/yoocfo-agent
                        </div>
                      </a>
                    </div>
                    <div className="text-center text-xs text-slate-300 space-y-2">
                      <div>
                        Локальный запуск:{" "}
                        <code className="px-2 py-0.5 rounded bg-slate-800 text-blue-300">
                          docker compose up
                        </code>
                      </div>
                      <a
                        href="/pitch-assets/YooCFO_Pitch_Deck_Track2.pptx"
                        download="YooCFO_Pitch_Deck_Track2.pptx"
                        className="w-full h-9 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Скачать YooCFO_Pitch_Deck_Track2.pptx
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SLIDE 7 — Q&A BACKUP DECK (B1–B5) */}
            {slideIdx === 6 && (
              <div className="flex-1 p-6 sm:p-9 space-y-5 bg-slate-50/50">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
                    Бэкап-слайды B1–B5 · Ответы на вопросы жюри (2 мин Q&A)
                  </div>
                  <h2 className="font-display font-bold text-2xl text-slate-900 mt-1">
                    Технические детали, безопасность и 9/9 MCP ЮKassa
                  </h2>
                </div>

                <div className="flex flex-wrap gap-2">
                  {QA_BACKUPS.map((qa) => (
                    <button
                      key={qa.code}
                      type="button"
                      onClick={() => setActiveQa(qa.code)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                        activeQa === qa.code
                          ? "bg-blue-600 border-blue-600 text-white shadow-xs"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {qa.code} · {qa.title.split(",")[0].slice(0, 28)}
                    </button>
                  ))}
                </div>

                {QA_BACKUPS.filter((q) => q.code === activeQa).map((qa) => (
                  <div key={qa.code} className="card-surface p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-5 h-5 text-blue-600" />
                      <h3 className="font-display font-bold text-lg text-slate-900">
                        {qa.code}. {qa.title}
                      </h3>
                    </div>
                    <ul className="space-y-3 text-sm text-slate-700 leading-relaxed">
                      {qa.points.map((pt) => (
                        <li key={pt} className="flex items-start gap-2.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-1" />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>
      )}

      {/* =================================================================== */}
      {/* MODE 3: EMBEDDED LIVE INTERACTIVE SITE (SAMEORIGIN IFRAME + GUIDE)   */}
      {/* =================================================================== */}
      {mode === "live" && (
        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 grid grid-cols-1 xl:grid-cols-[290px_minmax(0,1fr)] gap-4">
          {/* Guided Judge Checklist */}
          <aside className="card-surface p-4 space-y-3 h-fit">
            <div>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                ЖИВОЙ ПРОД · #1550007
              </span>
              <h2 className="font-display font-bold text-sm text-slate-900 mt-1.5">
                Чеклист жюри (60 секунд)
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Справа открыт настоящий работающий сервис с живыми MCP ЮKassa и DAGGER v3.4.0.
              </p>
            </div>

            <div className="space-y-2">
              {LIVE_SANDBOX_STEPS.map((st) => (
                <div
                  key={st.num}
                  className="rounded-xl bg-slate-50 border border-slate-200/80 p-2.5 flex items-start gap-2"
                >
                  <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                    {st.num}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 leading-tight">{st.title}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5 leading-snug">{st.hint}</div>
                  </div>
                </div>
              ))}
            </div>

            <Link
              href="/"
              target="_blank"
              className="w-full h-9 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
            >
              Открыть на весь экран <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </aside>

          {/* Real Live App Embedded via SAMEORIGIN */}
          <div className="card-surface overflow-hidden flex flex-col min-h-[700px] h-[calc(100vh-100px)]">
            <div className="px-4 py-2 bg-slate-900 text-white flex items-center justify-between text-xs">
              <span className="font-mono text-[11px] text-slate-300">
                https://yoocfo.dagger.su/ (интерактивный режим)
              </span>
              <Link
                href="/"
                target="_blank"
                className="text-blue-300 hover:text-white inline-flex items-center gap-1 font-semibold"
              >
                В новой вкладке <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
            <iframe
              src="/"
              title="YooCFO Agent — живой интерактивный стенд"
              className="w-full flex-1 border-0 bg-white"
            />
          </div>
        </main>
      )}
    </div>
  );
}
