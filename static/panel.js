(function () {
  var TIME_ZONE = "America/Los_Angeles";
  // Car Thing mic is very quiet. Browser noise suppression / auto gain can erase weak speech,
  // so capture it raw; the PC server normalizes the level before transcribing.
  var MIC_CONSTRAINTS = {
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    video: false
  };

  var stage = document.getElementById("stage");
  var clockEl = document.getElementById("clock");
  var dateEl = document.getElementById("date");
  var weatherEl = document.getElementById("weather");
  var badgeEl = document.getElementById("badge");
  var listeningMsg = document.getElementById("listening-msg");
  var thinkingMsg = document.getElementById("thinking-msg");
  var answerWrap = document.getElementById("answer-wrap");
  var heardEl = document.getElementById("heard");
  var answerEl = document.getElementById("answer");
  var sourcesEl = document.getElementById("sources");
  var draftEl = document.getElementById("draft");
  var askBtn = document.getElementById("ask-btn");
  var micBtn = document.getElementById("mic-btn");
  var statusEl = document.getElementById("status");
  var taglineEl = document.getElementById("tagline");
  var screenBtn = document.getElementById("screen-btn");
  var electroBtn = document.getElementById("electro-btn");
  var levelFill = document.getElementById("level-fill");

  var phase = "idle";
  var muted = false;
  var lastQuestion = "";
  var lastAnswer = null;
  var panelToken = "";
  var demoMode = true;
  var recorder = null;
  var chunks = [];
  var recordingStream = null;
  var voiceMode = "";
  // Tap once to talk: an RMS voice-activity detector ends the clip after you pause.
  // A fresh capture stream has a click and a slow DC settle for ~1 s, so a high-pass filter feeds the
  // analyser, the noise floor is a running minimum from calibrateFrom on, and detection arms at armAt.
  var VAD = { calibrateFrom: 400, armAt: 600, minThreshold: 0.004, floorCap: 0.012, mult: 3,
              silenceMs: 1200, noSpeechMs: 6000, maxMs: 15000, tickMs: 50 };
  var vad = null;
  var lastVad = {};
  var lastReplyAt = 0;
  var ttsAudio = null;
  var ttsToken = 0;
  var ttsState = "idle";
  var electroPending = [];
  var inboxCursor = null;
  var DESCRIBE_RE = /what('?s| is| are)\s+(currently\s+)?(on|showing on)\s+(the\s+|my\s+|your\s+)?(screen|display|panel)|describe\s+(the\s+|my\s+|your\s+)?(screen|display|panel)|what\s+am\s+i\s+(looking|seeing)\s+(at|on)/i;
  var ELECTRO_RE = /^\W*(?:hey\s+|please\s+)?(ask|tell|message|ping|send)\s+electr(?:o|a)\b[\s,:.\-]*(?:to\s+|that\s+|about\s+)?([\s\S]*)$/i;
  try { var storedCursor = window.localStorage.getItem("le_inbox_cursor"); inboxCursor = storedCursor === null ? null : parseInt(storedCursor, 10); } catch (err) {}

  function tokenFromUrl() {
    var params = new URLSearchParams(window.location.search);
    return params.get("token") || "";
  }

  panelToken = tokenFromUrl();

  function formatTime(now) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    }).format(now);
  }

  function formatDate(now) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      weekday: "long",
      month: "long",
      day: "numeric"
    }).format(now) + " · Pacific";
  }

  // The Car Thing has no RTC or NTP over USB, so its own clock is wrong.
  // clockOffsetMs = (PC time from the server's Date header) - (this device's time).
  var clockOffsetMs = 0;

  function tick() {
    var now = new Date(Date.now() + clockOffsetMs);
    clockEl.textContent = formatTime(now);
    dateEl.textContent = formatDate(now);
  }

  tick();
  setInterval(tick, 1000);

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function updateAskButton() {
    var ready = phase !== "listening" && phase !== "thinking" && draftEl.value.trim() !== "";
    askBtn.disabled = !ready;
    if (ready) {
      askBtn.classList.add("ready");
    } else {
      askBtn.classList.remove("ready");
    }
  }

  function setPhase(next) {
    phase = next;
    var idle = next === "idle";
    stage.className = idle ? "idle" : "active";
    listeningMsg.hidden = next !== "listening";
    thinkingMsg.hidden = next !== "thinking";
    answerWrap.hidden = next !== "answering";
    draftEl.disabled = next === "listening" || next === "thinking";
    micBtn.disabled = next === "thinking";
    if (next === "listening") {
      micBtn.classList.add("listening");
    } else {
      micBtn.classList.remove("listening");
    }
    if (muted) {
      micBtn.classList.add("muted");
    } else if (next !== "listening") {
      micBtn.classList.remove("muted");
    }
    updateAskButton();
  }

  function showAnswer(question, payload) {
    lastQuestion = question;
    lastAnswer = payload;
    heardEl.textContent = question;
    answerEl.textContent = payload.text || payload.error || "";
    sourcesEl.innerHTML = "";
    var sources = payload.sources || [];
    var i;
    for (i = 0; i < sources.length; i++) {
      var card = document.createElement("span");
      card.className = "source-card";
      card.textContent = sources[i];
      sourcesEl.appendChild(card);
    }
    setPhase("answering");
    answerWrap.scrollTop = 0;
    if (!payload.noSpeak) {
      speak(payload.text);
    }
  }

  // ---- speech: Electro's voice (xAI "Leo" via the PC /tts), browser speech as fallback
  function stopSpeaking() {
    ttsToken++;
    if (ttsAudio) {
      try { ttsAudio.pause(); } catch (err) {}
      if (ttsAudio._url) { try { URL.revokeObjectURL(ttsAudio._url); } catch (err2) {} }
      ttsAudio = null;
    }
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (err3) {}
    }
    ttsState = "idle";
  }

  function speakFallback(text) {
    ttsState = "fallback";
    if (muted || !window.speechSynthesis) { return; }
    try {
      var utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.1;
      window.speechSynthesis.speak(utterance);
    } catch (err) {}
  }

  function speak(text) {
    if (muted || !text) { return; }
    stopSpeaking();
    var token = ++ttsToken;
    if (demoMode) { speakFallback(text); return; }
    var started = Date.now();
    ttsState = "fetching";
    fetch("/tts", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, authHeaders()),
      body: JSON.stringify({ text: text })
    })
      .then(function (res) {
        if (!res.ok) { throw new Error("tts " + res.status); }
        return res.blob();
      })
      .then(function (blob) {
        if (token !== ttsToken) { return; }
        var url = URL.createObjectURL(blob);
        var audio = new Audio(url);
        audio._url = url;
        ttsAudio = audio;
        audio.onended = function () { ttsState = "ended"; try { URL.revokeObjectURL(url); } catch (e) {} };
        audio.onerror = function () { if (token === ttsToken) { speakFallback(text); } };
        var playing = audio.play();
        ttsState = "playing (" + (Date.now() - started) + " ms to start, " + blob.size + " bytes)";
        if (playing && playing.catch) {
          playing.catch(function (err) {
            ttsState = "play blocked: " + (err && err.name);
            if (token === ttsToken) { speakFallback(text); }
          });
        }
      })
      .catch(function (err) {
        ttsState = "tts failed: " + (err && err.message);
        if (token === ttsToken) { speakFallback(text); }
      });
  }

  function goHome() {
    stopRecording(false);
    stopSpeaking();
    setPhase("idle");
    setStatus(muted ? "Muted · press 4 or the knob to unmute" : "Press the knob or tap the mic to talk");
  }

  function authHeaders() {
    var headers = {};
    if (panelToken) {
      headers["X-Panel-Token"] = panelToken;
    }
    return headers;
  }

  function ask(text) {
    var question = (text || "").trim();
    if (!question) {
      return;
    }
    if (phase === "listening" || phase === "thinking") {
      return;
    }
    if (DESCRIBE_RE.test(question)) {
      draftEl.value = "";
      describeScreen(false);
      return;
    }
    var electroMatch = ELECTRO_RE.exec(question);
    if (electroMatch) {
      draftEl.value = "";
      sendToElectro(electroMatch[2], /^(tell|message|send)$/i.test(electroMatch[1]) ? "tell" : "ask");
      return;
    }
    stopRecording(false);
    stopSpeaking();
    draftEl.value = "";
    updateAskButton();
    heardEl.textContent = question;
    answerEl.textContent = "";
    sourcesEl.innerHTML = "";
    setPhase("thinking");
    setStatus("Little Electro is thinking");

    fetch("/ask", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, authHeaders()),
      body: JSON.stringify({ text: question })
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { ok: res.ok, body: body };
        });
      })
      .then(function (result) {
        var body = result.body || {};
        if (!body.ok) {
          showAnswer(question, { text: body.error || "Something went wrong.", sources: [] });
          setStatus(body.error || "Request failed");
          return;
        }
        showAnswer(question, body);
        setStatus(body.demo ? "Sample answer" : "Answer");
      })
      .catch(function () {
        showAnswer(question, { text: "Could not reach the PC backend.", sources: [] });
        setStatus("Could not reach the PC backend");
      });
  }

  function hasMediaRecorder() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  function stopVad() {
    if (vad) {
      clearInterval(vad.timer);
      try { vad.source.disconnect(); } catch (err) {}
      try { vad.ctx.close(); } catch (err2) {}
      vad = null;
    }
    if (levelFill) {
      levelFill.style.width = "0%";
      levelFill.classList.remove("hot");
    }
  }

  function vadFinish(send) {
    lastVad.result = send ? "auto-send" : "no-speech";
    if (send) {
      stopRecording(true);
      return;
    }
    stopRecording(false);
    voiceMode = "";
    electroBtn.classList.remove("armed");
    setPhase("idle");
    setStatus("I didn't hear anything. Tap the mic and try again.");
  }

  function vadTick() {
    if (!vad) { return; }
    if (vad.ctx.state === "suspended") { try { vad.ctx.resume(); } catch (err) {} }
    vad.analyser.getFloatTimeDomainData(vad.buf);
    var sum = 0;
    for (var i = 0; i < vad.buf.length; i++) { sum += vad.buf[i] * vad.buf[i]; }
    var rms = Math.sqrt(sum / vad.buf.length);
    var now = Date.now();
    var t = now - vad.start;
    vad.ema = vad.ema === null ? rms : vad.ema * 0.7 + rms * 0.3;
    if (t >= VAD.calibrateFrom) {
      vad.floor = vad.floor === null ? vad.ema : Math.min(vad.floor, vad.ema);
      vad.threshold = Math.max(Math.min(vad.floor, VAD.floorCap) * VAD.mult, VAD.minThreshold);
      lastVad.floor = vad.floor;
      lastVad.threshold = vad.threshold;
    }
    if (levelFill) {
      levelFill.style.width = Math.min(100, Math.sqrt(rms / 0.08) * 100) + "%";
      if (vad.threshold !== null && rms > vad.threshold) { levelFill.classList.add("hot"); } else { levelFill.classList.remove("hot"); }
    }
    if (vad.threshold !== null && t >= VAD.armAt) {
      if (rms > vad.threshold) {
        vad.hot++;
        if (vad.hot >= 3 && !vad.speech) {
          vad.speech = true;
          lastVad.speechAt = t;
          setStatus("Listening · I hear you, I'll send when you pause (tap to send now)");
        }
      } else {
        vad.hot = 0;
      }
      if (vad.speech && rms > vad.threshold * 0.7) { vad.lastVoice = now; }
      lastVad.peakRms = Math.max(lastVad.peakRms || 0, rms);
    }
    if (vad.speech && now - vad.lastVoice >= VAD.silenceMs) {
      vadFinish(true);
    } else if (!vad.speech && t >= VAD.noSpeechMs) {
      vadFinish(false);
    } else if (t >= VAD.maxMs) {
      vadFinish(vad.speech);
    }
  }

  function startVad(stream) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    lastVad = { startedAt: Date.now() };
    if (!Ctx) { return; }
    try {
      var ctx = new Ctx();
      var source = ctx.createMediaStreamSource(stream);
      var analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      var highpass = ctx.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 120;
      source.connect(highpass);
      highpass.connect(analyser);
      vad = { ctx: ctx, source: source, analyser: analyser, buf: new Float32Array(analyser.fftSize),
              start: Date.now(), ema: null, floor: null, threshold: null, speech: false, hot: 0,
              lastVoice: 0, timer: null };
      vad.timer = setInterval(vadTick, VAD.tickMs);
    } catch (err) {
      vad = null;
    }
  }

  function stopRecording(send) {
    stopVad();
    if (recordingStream) {
      recordingStream.getTracks().forEach(function (track) {
        track.stop();
      });
      recordingStream = null;
    }
    if (recorder && recorder.state !== "inactive") {
      try {
        if (!send) {
          recorder.ondataavailable = null;
          recorder.onstop = null;
        }
        recorder.stop();
      } catch (err) {}
    }
    recorder = null;
  }

  function finishVoiceUpload(blob) {
    var mode = voiceMode;
    voiceMode = "";
    electroBtn.classList.remove("armed");
    setPhase("thinking");
    setStatus(mode === "electro" ? "Getting your message for Electro" : "Little Electro is thinking");
    var form = new FormData();
    form.append("file", blob, "clip.webm");
    fetch("/voice" + (mode === "electro" ? "?mode=electro" : ""), {
      method: "POST",
      headers: authHeaders(),
      body: form
    })
      .then(function (res) {
        return res.json().then(function (body) {
          return { status: res.status, body: body };
        });
      })
      .then(function (result) {
        var body = result.body || {};
        if (result.status === 501 || (body.error && body.error.indexOf("speech-to-text not set up") !== -1)) {
          setPhase("idle");
          setStatus("Speech-to-text not set up yet. Install faster-whisper on the PC, or type a question.");
          return;
        }
        if (!body.ok) {
          var fallbackQ = body.transcript || "Voice question";
          showAnswer(fallbackQ, { text: body.error || "Voice request failed.", sources: [] });
          setStatus(body.error || "Voice request failed");
          return;
        }
        if (body.action === "describe") {
          describeScreen(true);
          return;
        }
        if (body.action === "electro") {
          if (body.message) {
            sendToElectro(body.message, body.kind || "ask");
          } else {
            armElectroVoice(false);
          }
          return;
        }
        var question = body.transcript || "Voice question";
        showAnswer(question, body);
        setStatus(body.demo ? "Sample answer" : "Answer");
      })
      .catch(function () {
        setPhase("idle");
        setStatus("Could not reach the PC backend");
      });
  }

  function startRecording() {
    chunks = [];
    navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS)
      .then(function (stream) {
        recordingStream = stream;
        var mime = "";
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported("audio/webm")) {
          mime = "audio/webm";
        }
        recorder = mime ? new MediaRecorder(stream) : new MediaRecorder(stream);
        recorder.ondataavailable = function (event) {
          if (event.data && event.data.size) {
            chunks.push(event.data);
          }
        };
        recorder.onstop = function () {
          var blob = new Blob(chunks, { type: chunks[0] ? chunks[0].type : "audio/webm" });
          chunks = [];
          if (recordingStream) {
            recordingStream.getTracks().forEach(function (track) { track.stop(); });
            recordingStream = null;
          }
          if (blob.size < 600) {
            setPhase("idle");
            setStatus("That recording was empty. Tap the mic, speak, then tap again to send.");
            return;
          }
          finishVoiceUpload(blob);
        };
        recorder.start();
        setPhase("listening");
        setStatus(voiceMode === "electro"
          ? "Listening · say your message for Electro, I'll send when you pause"
          : "Listening · just speak, I'll send when you pause (tap to send now)");
        startVad(stream);
      })
      .catch(function () {
        setPhase("idle");
        setStatus("No microphone available. Type a question, or allow mic access over HTTPS.");
      });
  }

  function toggleTalk() {
    if (muted) {
      muted = false;
      micBtn.classList.remove("muted");
      setStatus("Unmuted");
    }
    if (phase === "thinking") {
      return;
    }
    if (phase === "listening") {
      if (recorder) {
        stopRecording(true);
      } else {
        setPhase("thinking");
        setStatus("Little Electro is thinking");
        ask("Sample voice question");
      }
      return;
    }
    if (!hasMediaRecorder()) {
      setPhase("listening");
      setStatus("No microphone on this browser. Type a question, or install a mic.");
      setTimeout(function () {
        if (phase === "listening") {
          setPhase("idle");
          ask("Sample voice question");
        }
      }, 900);
      return;
    }
    startRecording();
  }

  function stopMute() {
    if (phase === "listening") {
      stopRecording(false);
      setPhase("idle");
    }
    stopSpeaking();
    muted = !muted;
    if (muted) {
      micBtn.classList.add("muted");
      setStatus("Muted · press 4 again to unmute");
    } else {
      micBtn.classList.remove("muted");
      setStatus("Unmuted");
    }
  }

  function repeatLast() {
    if (!lastAnswer) {
      setStatus("Nothing to repeat yet");
      return;
    }
    showAnswer(lastQuestion, lastAnswer);
    setStatus("Last answer");
  }

  function runPreset(name) {
    if (name === "weather") {
      ask("What's the weather?");
    } else if (name === "news") {
      ask("Give me a short news brief.");
    } else if (name === "describe") {
      if (!busy()) { describeScreen(false); }
    } else if (name === "electro") {
      electroButton();
    } else if (name === "repeat") {
      repeatLast();
    } else if (name === "stop") {
      stopMute();
    }
  }

  function scrollAnswer(delta) {
    if (answerWrap.hidden) {
      return;
    }
    answerWrap.scrollTop = answerWrap.scrollTop + delta;
  }

  function busy() {
    return phase === "listening" || phase === "thinking";
  }

  draftEl.addEventListener("input", updateAskButton);
  draftEl.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!busy()) {
        ask(draftEl.value);
      }
    }
  });
  askBtn.addEventListener("click", function () {
    ask(draftEl.value);
  });
  micBtn.addEventListener("click", function () {
    toggleTalk();
  });

  window.DeskPanel = {
    toggleTalk: toggleTalk,
    scrollAnswer: scrollAnswer,
    goHome: goHome,
    runPreset: runPreset,
    stopMute: stopMute,
    ask: ask,
    isBusy: busy,
    describeScreen: function () { describeScreen(false); },
    ttsState: function () { return ttsState; },
    vadState: function () { return JSON.stringify(lastVad); },
    lastReplyAt: function () { return lastReplyAt; }
  };

  // ---- "What's on screen": a DOM snapshot (no screenshot) described by the PC
  function isVisible(el) {
    return !!el && !el.hidden && el.offsetParent !== null;
  }

  function snapshot() {
    var snap = {
      screen: "Little Electro desk panel, 800x480",
      clock: clockEl.textContent,
      date: dateEl.textContent,
      mode: phase,
      muted: muted,
      badge: badgeEl.textContent,
      status: statusEl.textContent
    };
    if (isVisible(weatherEl)) { snap.weather = weatherEl.textContent; }
    if (isVisible(listeningMsg)) { snap.hint = listeningMsg.textContent; }
    if (isVisible(thinkingMsg)) { snap.hint = thinkingMsg.textContent; }
    if (isVisible(answerWrap)) {
      snap.question = heardEl.textContent;
      snap.answer = answerEl.textContent.slice(0, 600);
      var cards = sourcesEl.querySelectorAll(".source-card");
      if (cards.length) {
        snap.sources = [];
        for (var i = 0; i < cards.length && i < 5; i++) { snap.sources.push(cards[i].textContent); }
      }
    }
    if (draftEl.value) { snap.typed_text = draftEl.value; }
    var buttons = document.querySelectorAll("button");
    snap.buttons = [];
    for (var b = 0; b < buttons.length; b++) {
      var btn = buttons[b];
      if (!isVisible(btn)) { continue; }
      var label = btn.getAttribute("aria-label") || btn.textContent.trim();
      var state = btn.disabled ? " (disabled)" : "";
      if (btn.classList.contains("listening")) { state = " (listening)"; }
      if (btn.classList.contains("muted")) { state = " (muted)"; }
      snap.buttons.push(label + state);
    }
    if (electroPending.length) { snap.waiting_for_electro_reply = electroPending.length; }
    return snap;
  }

  function describeScreen(fromVoice) {
    var snap = snapshot();
    if (fromVoice) { snap.mode = "idle"; delete snap.hint; }
    stopRecording(false);
    stopSpeaking();
    heardEl.textContent = "What's on screen";
    answerEl.textContent = "";
    sourcesEl.innerHTML = "";
    setPhase("thinking");
    setStatus("Looking at my screen");
    fetch("/describe", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, authHeaders()),
      body: JSON.stringify({ snapshot: snap })
    })
      .then(function (res) {
        return res.json().then(function (body) { return body; });
      })
      .then(function (body) {
        if (!body || !body.ok) {
          showAnswer("What's on screen", { text: (body && body.error) || "I couldn't describe the screen.", sources: [], noSpeak: true });
          return;
        }
        showAnswer("What's on screen", body);
        setStatus(body.demo ? "Sample description" : "Screen described");
      })
      .catch(function () {
        showAnswer("What's on screen", { text: "Could not reach the PC backend.", sources: [], noSpeak: true });
      });
  }

  // ---- Two-way link to Electro (replies take about a minute)
  function updateElectroUi() {
    var now = Date.now();
    electroPending = electroPending.filter(function (item) { return now - item.at < 15 * 60 * 1000; });
    taglineEl.textContent = electroPending.length ? "Waiting for Electro's reply…" : "Electro's desk-panel sidekick";
    if (electroPending.length) {
      electroBtn.classList.add("waiting");
    } else {
      electroBtn.classList.remove("waiting");
    }
  }

  function armElectroVoice(startNow) {
    voiceMode = "electro";
    electroBtn.classList.add("armed");
    if (startNow) {
      toggleTalk();
      if (phase === "listening") { setStatus("Listening · say your message for Electro, then tap to send"); }
    } else {
      setPhase("idle");
      setStatus("Tap the mic and say what to send to Electro");
    }
  }

  function electroButton() {
    if (phase === "thinking") { return; }
    if (phase === "listening") { toggleTalk(); return; }
    var typed = draftEl.value.trim();
    if (typed) {
      sendToElectro(typed, "ask");
    } else {
      armElectroVoice(true);
    }
  }

  function sendToElectro(text, kind) {
    var message = (text || "").trim();
    if (!message) {
      armElectroVoice(false);
      return;
    }
    stopRecording(false);
    stopSpeaking();
    draftEl.value = "";
    updateAskButton();
    var label = "To Electro: " + message;
    // Instant local acknowledgment: show and say it before the network call returns.
    showAnswer(label, {
      text: "Sent to Electro. Replies usually take about a minute. I'll show it here and read it out when it arrives.",
      sources: [],
      noSpeak: true
    });
    setStatus("Sent to Electro · waiting for a reply (about a minute)");
    speak("Sent to Electro.");
    var sentAt = Date.now();
    fetch("/electro/send", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, authHeaders()),
      body: JSON.stringify({ text: message, kind: kind || "ask" })
    })
      .then(function (res) {
        return res.json().then(function (body) { return body; });
      })
      .then(function (body) {
        if (!body || !body.ok) {
          var err = (body && body.error) || "Could not send to Electro.";
          stopSpeaking();
          if (heardEl.textContent === label) { answerEl.textContent = err; }
          setStatus(err);
          return;
        }
        electroPending.push({ id: body.id, at: sentAt });
        updateElectroUi();
      })
      .catch(function () {
        stopSpeaking();
        if (heardEl.textContent === label) { answerEl.textContent = "Could not reach the PC backend."; }
        setStatus("Could not reach the PC backend");
      });
  }

  function setInboxCursor(value) {
    inboxCursor = value;
    try { window.localStorage.setItem("le_inbox_cursor", String(value)); } catch (err) {}
  }

  function deliverReply(reply) {
    setInboxCursor(reply.seq);
    lastReplyAt = Date.now();
    var matched = false;
    electroPending = electroPending.filter(function (item) {
      if (!matched && (item.id === reply.id || !reply.id)) { matched = true; return false; }
      return true;
    });
    if (!matched && electroPending.length) { electroPending.shift(); }
    updateElectroUi();
    showAnswer("Electro replied", { text: reply.text, sources: [] });
    setStatus("Reply from Electro");
  }

  // Long poll: the PC holds this request open (up to 20 s) and answers the moment a reply lands.
  function inboxLoop() {
    var url = "/electro/inbox" + (inboxCursor === null ? "" : "?since=" + inboxCursor + "&wait=20");
    fetch(url, { headers: authHeaders(), cache: "no-store" })
      .then(function (res) { return res.json(); })
      .then(function (body) {
        var delay = 0;
        if (!body || !body.ok) {
          delay = 3000;
        } else if (inboxCursor === null) {
          setInboxCursor(body.last);
        } else if (body.replies && body.replies.length) {
          if (phase === "listening" || phase === "thinking") {
            delay = 700;
          } else {
            deliverReply(body.replies[0]);
          }
        }
        setTimeout(inboxLoop, delay);
      })
      .catch(function () { setTimeout(inboxLoop, 3000); });
  }

  // ---- Weather tile (the PC fetches Open-Meteo; the Car Thing has no internet)
  function loadWeather() {
    fetch("/weather", { headers: authHeaders(), cache: "no-store" })
      .then(function (res) { return res.json(); })
      .then(function (body) {
        if (body && body.ok && body.summary) {
          weatherEl.textContent = body.summary;
          weatherEl.hidden = false;
        } else if (!demoMode) {
          weatherEl.hidden = true;
        }
      })
      .catch(function () {
        if (!demoMode) { weatherEl.hidden = true; }
      });
  }

  screenBtn.addEventListener("click", function () {
    if (!busy()) { describeScreen(false); }
  });
  electroBtn.addEventListener("click", function () {
    electroButton();
  });
  setInterval(updateElectroUi, 30000);
  setInterval(loadWeather, 10 * 60 * 1000);
  inboxLoop();

  function syncClock() {
    var sent = Date.now();
    return fetch("/status", { headers: authHeaders(), cache: "no-store" })
      .then(function (res) {
        var received = Date.now();
        var header = res.headers.get("Date");
        var serverMs = header ? Date.parse(header) : NaN;
        if (!isNaN(serverMs)) {
          // Date has 1 s resolution: assume the middle of that second.
          clockOffsetMs = serverMs + 500 - (sent + received) / 2;
          tick();
        }
        return res;
      });
  }

  setInterval(function () { syncClock().catch(function () {}); }, 60 * 1000);

  syncClock()
    .then(function (res) { return res.json(); })
    .then(function (body) {
      demoMode = !body || body.demo !== false;
      if (demoMode) {
        badgeEl.textContent = "Demo · sample answers only";
        badgeEl.classList.remove("live");
      } else {
        badgeEl.textContent = "Live · Little Electro";
        badgeEl.classList.add("live");
      }
      loadWeather();
      if (!demoMode) {
        fetch("/tts", { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, authHeaders()),
          body: JSON.stringify({ text: "Sent to Electro." }) }).catch(function () {});
      }
    })
    .catch(function () {});

  setPhase("idle");
  setStatus("Press the knob or tap the mic to talk");
  updateAskButton();
})();
