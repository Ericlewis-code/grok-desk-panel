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

  var phase = "idle";
  var muted = false;
  var lastQuestion = "";
  var lastAnswer = null;
  var panelToken = "";
  var demoMode = true;
  var recorder = null;
  var chunks = [];
  var recordingStream = null;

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
    if (!muted && payload.text && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        var utterance = new SpeechSynthesisUtterance(payload.text);
        utterance.rate = 1;
        window.speechSynthesis.speak(utterance);
      } catch (err) {}
    }
  }

  function goHome() {
    stopRecording(false);
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (err) {}
    }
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
    stopRecording(false);
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (err) {}
    }
    draftEl.value = "";
    updateAskButton();
    heardEl.textContent = question;
    answerEl.textContent = "";
    sourcesEl.innerHTML = "";
    setPhase("thinking");
    setStatus("Electro is thinking");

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

  function stopRecording(send) {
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
    setPhase("thinking");
    setStatus("Electro is thinking");
    var form = new FormData();
    form.append("file", blob, "clip.webm");
    fetch("/voice", {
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
        setStatus("Listening · press the knob or tap the mic to send");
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
        setStatus("Electro is thinking");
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
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (err) {}
    }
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
    isBusy: busy
  };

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
        weatherEl.hidden = false;
      } else {
        badgeEl.textContent = "Live · Electro";
        badgeEl.classList.add("live");
        weatherEl.hidden = true;
      }
    })
    .catch(function () {});

  setPhase("idle");
  setStatus("Press the knob or tap the mic to talk");
  updateAskButton();
})();
