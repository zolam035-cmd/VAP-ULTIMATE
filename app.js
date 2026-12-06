
/************************************************************
 * VAP ULTIMATE - APP.JS V5
 * Supabase + Cloudflare Worker + Mux
 * Like Count + Comment Count + View Count
 ************************************************************/

(() => {
"use strict";

/* ================= CONFIG ================= */

const cfg = window.VAP_CONFIG || {};
const SUPABASE_URL = cfg.SUPABASE_URL;
const SUPABASE_KEY = cfg.SUPABASE_ANON_KEY;
const WORKER_URL = (cfg.WORKER_URL || "").replace(/\/$/, "");

const $ = id => document.getElementById(id);

const supabaseLib = window.supabase;
let db = null;
let currentUser = null;
let currentSession = null;
let currentProfile = null;
let authMode = "login";
let feedMode = "latest";
let liveData = null;
let cameraStream = null;
let hlsInstances = [];
let feedObserver = null;
let toastTimer = null;

// Prevent duplicate view requests during this page session.
const viewedVideoIds = new Set();

const PAGE_IDS = [
  "feedPage", "searchPage", "uploadPage",
  "livePage", "walletPage", "profilePage", "adminPage"
];

/* ================= HELPERS ================= */

function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.display = "none";
  }, 3500);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function money(value) {
  return Number(value || 0).toLocaleString("en-US");
}

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value ?? "";
}

function showModal(id) {
  const el = $(id);
  if (el) el.classList.add("open");
}

function hideModal(id) {
  const el = $(id);
  if (el) el.classList.remove("open");
}

function setBusy(button, busy, text) {
  if (!button) return;

  if (busy) {
    button.dataset.oldText = button.textContent;
    button.disabled = true;
    button.textContent = text || "Please wait...";
  } else {
    button.disabled = false;
    button.textContent = button.dataset.oldText || button.textContent;
  }
}

function requireLogin() {
  if (currentUser) return true;

  toast("Please sign in first.");
  showModal("authModal");
  return false;
}

async function workerRequest(path, method = "GET", body = null) {
  if (!WORKER_URL) {
    throw new Error("Worker URL is missing in config.js");
  }

  if (!currentSession?.access_token) {
    throw new Error("Please sign in again.");
  }

  const response = await fetch(WORKER_URL + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + currentSession.access_token
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.success === false) {
    throw new Error(
      data.error || data.message ||
      "Server request failed (" + response.status + ")"
    );
  }

  return data;
}

/* ================= NAVIGATION ================= */

function page(pageId) {
  if (!PAGE_IDS.includes(pageId)) return;

  PAGE_IDS.forEach(id => {
    const el = $(id);
    if (el) el.classList.toggle("active", id === pageId);
  });

  document.querySelectorAll(
    ".nav-item, .nav-create, [data-page]"
  ).forEach(btn => {
    if (btn.dataset.page) {
      btn.classList.toggle(
        "active",
        btn.dataset.page === pageId
      );
    }
  });

  if (pageId === "feedPage") loadFeed();
  if (pageId === "walletPage") loadWallet();
  if (pageId === "profilePage") loadProfile();
  if (pageId === "livePage") loadLivePage();
  if (pageId === "adminPage") loadAdminPayments();
}

/* ================= AUTH ================= */

function updateAuthUI() {
  const authBtn = $("authOpen");

  if (authBtn) {
    authBtn.textContent = currentUser ? "Sign out" : "Sign in";
  }

  const profileTop = $("profileTop");

  if (profileTop) {
    profileTop.classList.toggle("hidden", !currentUser);
    profileTop.textContent = (
      currentProfile?.display_name ||
      currentUser?.email ||
      "V"
    ).slice(0, 1).toUpperCase();
  }
}

function setAuthMode(mode) {
  authMode = mode;

  const signup = mode === "signup";

  setText(
    "authTitle",
    signup ? "Create your VAP account" : "Welcome to VAP"
  );

  setText(
    "authSubmit",
    signup ? "Create account" : "Sign in"
  );

  setText(
    "authSwitchText",
    signup ? "Already have an account?" : "New to VAP?"
  );

  setText(
    "authSwitch",
    signup ? "Sign in" : "Create account"
  );

  $("authName")?.classList.toggle("hidden", !signup);

  if ($("authName")) {
    $("authName").required = signup;
  }
}

async function handleAuth(event) {
  event.preventDefault();

  if (!db) {
    return toast("Supabase is not configured.");
  }

  const button = $("authSubmit");
  const email = $("authEmail")?.value.trim();
  const password = $("authPassword")?.value;
  const name = $("authName")?.value.trim();

  if (!email || !password) {
    return toast("Enter email and password.");
  }

  if (password.length < 8) {
    return toast("Password must be at least 8 characters.");
  }

  if (authMode === "signup" && !name) {
    return toast("Enter your name.");
  }

  setBusy(button, true, "Connecting...");

  try {
    let result;

    if (authMode === "signup") {
      result = await db.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: name }
        }
      });
    } else {
      result = await db.auth.signInWithPassword({
        email,
        password
      });
    }

    if (result.error) throw result.error;

    if (authMode === "signup" && !result.data.session) {
      setText(
        "authMessage",
        "Account created. Check your email to confirm, then sign in."
      );

      toast("Check your email for confirmation.");
      return;
    }

    currentSession = result.data.session;
    currentUser = result.data.user;

    await loadProfile();
    hideModal("authModal");
    updateAuthUI();

    toast("Welcome to VAP!");
    page("feedPage");

  } catch (error) {
    setText("authMessage", error.message || "Authentication failed.");
    toast(error.message || "Sign in failed.");
  } finally {
    setBusy(button, false);
  }
}

async function signOut() {
  if (!db) return;

  const { error } = await db.auth.signOut();

  if (error) return toast(error.message);

  currentUser = null;
  currentSession = null;
  currentProfile = null;

  updateAuthUI();
  toast("Signed out.");
  page("feedPage");
}

async function loadProfileData() {
  if (!currentUser) return;

  const { data, error } = await db
    .from("profiles")
    .select("*")
    .eq("id", currentUser.id)
    .maybeSingle();

  if (!error) currentProfile = data || null;

  updateAuthUI();
}

async function loadProfile() {
  if (!currentUser) {
    setText("profileContent", "Please sign in to view your profile.");
    return;
  }

  await loadProfileData();

  const name =
    currentProfile?.display_name ||
    currentUser.user_metadata?.display_name ||
    currentUser.email;

  const el = $("profileContent");
  if (!el) return;

  el.innerHTML = `
    <div class="panel">
      <h2>${escapeHTML(name)}</h2>
      <p class="muted">${escapeHTML(currentUser.email)}</p>
      <p>${escapeHTML(currentProfile?.bio || "Welcome to VAP!")}</p>
      <button id="editProfileBtn" class="gold-btn full">
        Edit profile name
      </button>
      <button id="myAdminBtn" class="field full">
        Admin dashboard
      </button>
      <button id="profileSignOut" class="field full">
        Sign out
      </button>
    </div>
  `;

  $("editProfileBtn")?.addEventListener("click", editProfile);
  $("myAdminBtn")?.addEventListener(
    "click",
    () => page("adminPage")
  );
  $("profileSignOut")?.addEventListener("click", signOut);
}

async function editProfile() {
  const oldName = currentProfile?.display_name || "";
  const name = prompt("Enter your display name:", oldName);

  if (!name?.trim()) return;

  const { error } = await db.from("profiles").upsert({
    id: currentUser.id,
    display_name: name.trim()
  });

  if (error) return toast(error.message);

  await loadProfile();
  toast("Profile updated.");
}

/* ================= VIDEO FEED ================= */

function destroyHls() {
  if (feedObserver) {
    feedObserver.disconnect();
    feedObserver = null;
  }

  hlsInstances.forEach(instance => {
    try {
      instance.destroy();
    } catch (_) {}
  });

  hlsInstances = [];
}

function playVideo(video) {
  if (!video || !video.dataset.playback) return;

  const url =
    "https://stream.mux.com/" +
    encodeURIComponent(video.dataset.playback) +
    ".m3u8";

  video.muted = true;
  video.playsInline = true;

  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
    video.play().catch(() => {});
  } else if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({ enableWorker: true });

    hls.loadSource(url);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(() => {});
    });

    hlsInstances.push(hls);
  } else {
    video.src = url;
  }
}

/* ================= VIDEO COUNTERS ================= */

// Read aggregate counts from the video_stats view.
async function getVideoStats(videoIds) {
  if (!videoIds?.length) return {};

  const { data, error } = await db
    .from("video_stats")
    .select("video_id,like_count,comment_count,view_count")
    .in("video_id", videoIds);

  if (error) {
    console.warn("Video stats error:", error.message);
    return {};
  }

  const result = {};

  (data || []).forEach(row => {
    result[row.video_id] = {
      likes: Number(row.like_count || 0),
      comments: Number(row.comment_count || 0),
      views: Number(row.view_count || 0)
    };
  });

  return result;
}

// Read which videos the current user has liked.
async function getMyLikes(videoIds) {
  if (!currentUser || !videoIds?.length) {
    return new Set();
  }

  const { data, error } = await db
    .from("likes")
    .select("video_id")
    .eq("user_id", currentUser.id)
    .in("video_id", videoIds);

  if (error) {
    console.warn("My likes error:", error.message);
    return new Set();
  }

  return new Set((data || []).map(row => row.video_id));
}

// Update the visible counter elements for one video.
function updateCounterDisplay(videoId, counts) {
  const card = document.querySelector(
    `.video-card[data-video-id="${CSS.escape(videoId)}"]`
  );

  if (!card) return;

  const likeCount = card.querySelector('[data-count="likes"]');
  const commentCount = card.querySelector('[data-count="comments"]');
  const viewCount = card.querySelector('[data-count="views"]');

  if (likeCount) likeCount.textContent = money(counts.likes);
  if (commentCount) commentCount.textContent = money(counts.comments);
  if (viewCount) viewCount.textContent = money(counts.views);
}

// Refresh counts after a like, comment, or view.
async function refreshVideoStats(videoId) {
  if (!db || !videoId) return;

  const { data, error } = await db
    .from("video_stats")
    .select("video_id,like_count,comment_count,view_count")
    .eq("video_id", videoId)
    .maybeSingle();

  if (error) {
    console.warn("Counter refresh error:", error.message);
    return;
  }

  if (!data) return;

  updateCounterDisplay(videoId, {
    likes: Number(data.like_count || 0),
    comments: Number(data.comment_count || 0),
    views: Number(data.view_count || 0)
  });
}

// Refresh whether the current user liked a video.
async function refreshLikeButton(videoId) {
  if (!currentUser) return;

  const card = document.querySelector(
    `.video-card[data-video-id="${CSS.escape(videoId)}"]`
  );

  if (!card) return;

  const button = card.querySelector('[data-action="like"]');
  if (!button) return;

  const { data, error } = await db
    .from("likes")
    .select("id")
    .eq("video_id", videoId)
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.warn("Like state error:", error.message);
    return;
  }

  const liked = !!data;

  button.classList.toggle("liked", liked);
  button.dataset.liked = liked ? "1" : "0";
}

// Count a view once per signed-in user per video.
async function recordVideoView(videoId) {
  if (!currentUser || !videoId) return;

  if (viewedVideoIds.has(videoId)) return;

  viewedVideoIds.add(videoId);

  const { data, error } = await db
    .from("video_views")
    .upsert(
      {
        video_id: videoId,
        user_id: currentUser.id
      },
      {
        onConflict: "video_id,user_id",
        ignoreDuplicates: true
      }
    )
    .select("id");

  if (error) {
    // A duplicate view should not break video playback.
    if (error.code !== "23505") {
      console.warn("View recording error:", error.message);
    }
    return;
  }

  // If the row was inserted, refresh the count.
  if (data?.length) {
    await refreshVideoStats(videoId);
  }
}

function watchFeedVideos() {
  const videos = document.querySelectorAll(
    "#feed video[data-playback]"
  );

  if (!("IntersectionObserver" in window)) {
    videos.forEach(video => {
      playVideo(video);
      recordVideoView(
        video.closest(".video-card")?.dataset.videoId
      );
    });
    return;
  }

  feedObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      const video = entry.target;

      if (
        entry.isIntersecting &&
        entry.intersectionRatio > 0.6
      ) {
        videos.forEach(other => {
          if (other !== video) other.pause();
        });

        if (!video.dataset.loaded) {
          video.dataset.loaded = "1";
          playVideo(video);
        } else {
          video.play().catch(() => {});
        }

        const videoId =
          video.closest(".video-card")?.dataset.videoId;

        recordVideoView(videoId);

      } else {
        video.pause();
      }
    });
  }, {
    threshold: [0.2, 0.6, 0.9]
  });

  videos.forEach(video => {
    feedObserver.observe(video);
  });
}

async function loadFeed() {
  const feed = $("feed");
  if (!feed || !db) return;

  destroyHls();

  feed.innerHTML =
    '<div class="panel">Loading videos...</div>';

  try {
    let query = db.from("videos")
      .select("id,user_id,caption,playback_id,status,created_at")
      .eq("status", "ready")
      .not("playback_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(30);

    const { data, error } = await query;

    if (error) throw error;

    let videos = data || [];

    if (feedMode === "following") {
      if (!currentUser) {
        feed.innerHTML =
          '<div class="panel">Sign in to see videos from creators you follow.</div>';
        return;
      }

      const followsResult = await db.from("follows")
        .select("following_id")
        .eq("follower_id", currentUser.id);

      if (followsResult.error) {
        throw followsResult.error;
      }

      const ids = (followsResult.data || [])
        .map(row => row.following_id);

      videos = videos.filter(video =>
        ids.includes(video.user_id)
      );
    }

    if (!videos.length) {
      feed.innerHTML =
        '<div class="panel">No videos yet. Be the first to upload a video!</div>';
      return;
    }

    const videoIds = videos.map(video => video.id);

    const [stats, myLikes] = await Promise.all([
      getVideoStats(videoIds),
      getMyLikes(videoIds)
    ]);

    feed.innerHTML = videos.map(video => {
      const count = stats[video.id] || {
        likes: 0,
        comments: 0,
        views: 0
      };

      const liked = myLikes.has(video.id);

      return `
        <article class="video-card"
          data-video-id="${escapeHTML(video.id)}">

          <video muted playsinline loop preload="none"
            data-playback="${escapeHTML(video.playback_id)}">
          </video>

          <div class="vap-video-info">
            <p>@${escapeHTML(video.user_id.slice(0, 8))}</p>
            <p>${escapeHTML(video.caption || "")}</p>
          </div>

          <div class="vap-video-actions">

            <button
              data-action="like"
              data-id="${escapeHTML(video.id)}"
              data-liked="${liked ? "1" : "0"}"
              class="${liked ? "liked" : ""}"
              aria-label="Like video">
              ❤️ <span data-count="likes">${money(count.likes)}</span>
            </button>

            <button
              data-action="comment"
              data-id="${escapeHTML(video.id)}"
              aria-label="Comment on video">
              💬 <span data-count="comments">${money(count.comments)}</span>
            </button>

            <button
              data-action="follow"
              data-user="${escapeHTML(video.user_id)}"
              aria-label="Follow creator">
              ＋
            </button>

            <button
              data-action="share"
              data-id="${escapeHTML(video.id)}"
              aria-label="Share video">
              ↗
            </button>

            <span class="vap-view-count">
              👁️ <span data-count="views">${money(count.views)}</span>
            </span>

          </div>
        </article>
      `;
    }).join("");

    watchFeedVideos();

  } catch (error) {
    feed.innerHTML =
      `<div class="panel">Feed error: ${escapeHTML(error.message)}</div>`;
  }
}

/* ================= LIKE ================= */

async function likeVideo(videoId) {
  if (!requireLogin()) return;

  const { data: existing, error: checkError } = await db
    .from("likes")
    .select("id")
    .eq("video_id", videoId)
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (checkError) {
    return toast(checkError.message);
  }

  if (existing) {
    const { error } = await db
      .from("likes")
      .delete()
      .eq("id", existing.id);

    if (error) return toast(error.message);

    toast("Like removed.");

  } else {
    const { error } = await db.from("likes").insert({
      video_id: videoId,
      user_id: currentUser.id
    });

    if (error) return toast(error.message);

    toast("Liked!");
  }

  await Promise.all([
    refreshVideoStats(videoId),
    refreshLikeButton(videoId)
  ]);
}

/* ================= COMMENTS ================= */

async function commentVideo(videoId) {
  if (!requireLogin()) return;

  const content = prompt("Write your comment:");

  if (!content?.trim()) return;

  const { error } = await db.from("comments").insert({
    video_id: videoId,
    user_id: currentUser.id,
    content: content.trim()
  });

  if (error) return toast(error.message);

  toast("Comment posted.");

  await refreshVideoStats(videoId);
}

/* ================= FOLLOW ================= */

async function followUser(userId) {
  if (!requireLogin()) return;

  if (userId === currentUser.id) {
    return toast("You cannot follow yourself.");
  }

  const { error } = await db.from("follows").insert({
    follower_id: currentUser.id,
    following_id: userId
  });

  if (error) {
    if (error.code === "23505") {
      return toast("Already following.");
    }

    return toast(error.message);
  }

  toast("Following creator!");
}

/* ================= SHARE ================= */

async function shareVideo(videoId) {
  const url =
    location.origin +
    location.pathname +
    "?video=" +
    encodeURIComponent(videoId);

  try {
    if (navigator.share) {
      await navigator.share({
        title: "VAP Video",
        url
      });
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(url);
      toast("Video link copied.");
    } else {
      prompt("Copy this video link:", url);
    }
  } catch (_) {}
}

/* ================= UPLOAD VIDEO ================= */

async function uploadVideo() {
  if (!requireLogin()) return;

  const file = $("videoFile")?.files?.[0];
  const caption = $("videoTitle")?.value.trim() || "";
  const status = $("uploadStatus");
  const button = $("uploadBtn");

  if (!file) return toast("Select a video first.");

  if (!file.type.startsWith("video/")) {
    return toast("Choose a video file.");
  }

  const maxBytes =
    Number(cfg.MAX_VIDEO_SIZE_MB || 500) * 1024 * 1024;

  if (file.size > maxBytes) {
    return toast("Video is larger than the configured limit.");
  }

  setBusy(button, true, "Preparing upload...");

  if (status) {
    status.textContent = "Creating secure upload...";
  }

  try {
    const upload = await workerRequest(
      "/api/mux-upload",
      "POST",
      { caption }
    );

    if (!upload.uploadUrl || !upload.uploadId) {
      throw new Error(
        "Upload server did not return an upload URL."
      );
    }

    if (status) status.textContent = "Uploading video...";

    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();

      xhr.open("PUT", upload.uploadUrl);

      xhr.setRequestHeader(
        "Content-Type",
        file.type || "application/octet-stream"
      );

      xhr.upload.onprogress = event => {
        if (event.lengthComputable && status) {
          const percent = Math.round(
            event.loaded / event.total * 100
          );

          status.textContent = "Uploading: " + percent + "%";
          button.textContent = "Uploading " + percent + "%";
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          reject(
            new Error("Mux upload failed: " + xhr.status)
          );
        }
      };

      xhr.onerror = () => {
        reject(new Error("Network error during upload."));
      };

      xhr.send(file);
    });

    const { error: insertError } = await db.from("videos").insert({
      user_id: currentUser.id,
      caption,
      mux_upload_id: upload.uploadId,
      status: "processing"
    });

    if (insertError) {
      throw new Error(
        "Video uploaded, but database record failed: " +
        insertError.message
      );
    }

    if (status) {
      status.textContent =
        "Upload complete. Video is processing.";
    }

    if ($("videoFile")) $("videoFile").value = "";
    if ($("videoTitle")) $("videoTitle").value = "";
    if ($("videoTags")) $("videoTags").value = "";

    toast(
      "Video uploaded. It will appear when Mux finishes processing."
    );

  } catch (error) {
    if (status) status.textContent = error.message;
    toast(error.message);

  } finally {
    setBusy(button, false);
  }
}

/* ================= DISCOVER ================= */

async function searchVideos() {
  const term = $("searchInput")?.value.trim();
  const resultBox = $("searchResults");

  if (!resultBox || !db) return;

  if (!term) {
    resultBox.innerHTML = "";
    return;
  }

  resultBox.textContent = "Searching...";

  const { data, error } = await db.from("videos")
    .select("id,caption,playback_id,user_id,status")
    .eq("status", "ready")
    .ilike("caption", "%" + term + "%")
    .limit(20);

  if (error) {
    resultBox.textContent = error.message;
    return;
  }

  if (!data?.length) {
    resultBox.textContent = "No matching videos found.";
    return;
  }

  resultBox.innerHTML = data.map(video => `
    <div class="panel">
      <p>${escapeHTML(video.caption || "VAP video")}</p>
      <button class="gold-btn"
        data-open-video="${escapeHTML(video.id)}">
        Open video
      </button>
    </div>
  `).join("");
}

/* ================= WALLET & PAYMENTS ================= */

async function loadWallet() {
  const packageBox = $("coinPackages");

  if (!db) return;

  if (!currentUser) {
    if (packageBox) {
      packageBox.innerHTML =
        "<p>Sign in to load coin packages.</p>";
    }

    setText("walletCoins", "0");
    setText("walletDiamonds", "0");
    return;
  }

  if (packageBox) {
    packageBox.textContent = "Loading packages...";
  }

  try {
    const [
      packagesResult,
      walletResult,
      historyResult
    ] = await Promise.all([
      db.from("coin_packages")
        .select("id,price_etb,coins")
        .eq("active", true)
        .order("price_etb"),

      db.from("wallets")
        .select("*")
        .eq("user_id", currentUser.id)
        .maybeSingle(),

      db.from("payment_orders")
        .select("*")
        .eq("user_id", currentUser.id)
        .order("created_at", { ascending: false })
        .limit(10)
    ]);

    if (packagesResult.error) {
      throw packagesResult.error;
    }

    const packages = packagesResult.data || [];

    if (packageBox) {
      packageBox.innerHTML = packages.length
        ? packages.map(pkg => `
          <button class="field full package-btn"
            data-package="${escapeHTML(pkg.id)}">
            🪙 ${money(pkg.coins)} Coins —
            ${money(pkg.price_etb)} ETB
          </button>
        `).join("")
        : "<p>No active coin packages found.</p>";
    }

    const wallet = walletResult.data || {};

    const coinField = Object.keys(wallet).find(key =>
      /coin.*balance|balance.*coin|coins/i.test(key)
    );

    const diamondField = Object.keys(wallet).find(key =>
      /diamond/i.test(key)
    );

    setText(
      "walletCoins",
      coinField ? money(wallet[coinField]) : "0"
    );

    setText(
      "walletDiamonds",
      diamondField ? money(wallet[diamondField]) : "0"
    );

    const history = historyResult.data || [];
    const historyBox = $("paymentHistory");

    if (historyBox) {
      historyBox.innerHTML = history.length
        ? history.map(item => `
          <div class="panel">
            <b>
              ${money(item.amount_etb || item.price_etb || 0)} ETB
            </b>
            <p class="muted">
              Status: ${escapeHTML(item.status || "unknown")}
            </p>
            <p class="muted">
              Reference:
              ${escapeHTML(item.payment_reference || "Not submitted")}
            </p>
          </div>
        `).join("")
        : "No payment history yet.";
    }

  } catch (error) {
    if (packageBox) {
      packageBox.textContent =
        "Package loading error: " + error.message;
    }

    toast(error.message);
  }
}

async function createCoinPayment(packageId) {
  if (!requireLogin()) return;

  try {
    setText("paymentStatus", "Creating payment order...");

    const result = await workerRequest(
      "/api/payment/create",
      "POST",
      {
        packageId,
        paymentMethod: "telebirr"
      }
    );

    window.VAP_CURRENT_ORDER = result.orderId;

    setText(
      "selectedPackage",
      money(result.coins) +
      " coins — " +
      money(result.amountETB) +
      " ETB. Send payment to " +
      (result.paymentNumber || "Telebirr") +
      ". Then enter your transaction ID."
    );

    setText(
      "paymentStatus",
      "Order created. Complete Telebirr payment and submit the reference."
    );

    toast("Payment order created.");

  } catch (error) {
    setText("paymentStatus", error.message);
    toast(error.message);
  }
}

async function submitPaymentReference() {
  if (!requireLogin()) return;

  const orderId = window.VAP_CURRENT_ORDER;
  const transactionId =
    $("paymentReference")?.value.trim();

  if (!orderId) {
    return toast("Select a coin package first.");
  }

  if (!transactionId) {
    return toast("Enter your Telebirr transaction ID.");
  }

  try {
    setText("paymentStatus", "Submitting reference...");

    await workerRequest(
      "/api/payment/reference",
      "POST",
      {
        orderId,
        transactionId
      }
    );

    setText(
      "paymentStatus",
      "Reference submitted. Admin will verify your Telebirr payment."
    );

    if ($("paymentReference")) {
      $("paymentReference").value = "";
    }

    toast("Payment reference submitted.");
    await loadWallet();

  } catch (error) {
    setText("paymentStatus", error.message);
    toast(error.message);
  }
}

/* ================= ADMIN ================= */

async function loadAdminPayments() {
  const box = $("adminPayments");

  if (!box) return;

  if (!requireLogin()) {
    box.textContent = "Sign in with an admin account.";
    return;
  }

  box.textContent = "Loading pending payments...";

  try {
    const result = await workerRequest(
      "/api/admin/payments"
    );

    const payments = result.payments || [];

    if (!payments.length) {
      box.textContent = "No pending payments.";
      return;
    }

    box.innerHTML = payments.map(item => `
      <div class="panel">
        <b>
          ${escapeHTML(
            item.name || item.email || item.user_id || "Customer"
          )}
        </b>

        <p>${money(item.amount_etb)} ETB</p>

        <p>
          Transaction:
          ${escapeHTML(item.payment_reference || "Not submitted")}
        </p>

        <p class="muted">
          ${escapeHTML(item.status || "pending")}
        </p>

        <button class="gold-btn"
          data-approve="${escapeHTML(item.id)}">
          Approve
        </button>

        <button class="field"
          data-reject="${escapeHTML(item.id)}">
          Reject
        </button>
      </div>
    `).join("");

  } catch (error) {
    box.textContent = error.message;
  }
}

async function adminPaymentAction(orderId, action) {
  if (!confirm(
    "Have you checked the Telebirr payment receipt? Continue?"
  )) {
    return;
  }

  try {
    await workerRequest(
      "/api/admin/payment/" + action,
      "POST",
      { orderId }
    );

    toast("Payment " + action + " request completed.");
    await loadAdminPayments();

  } catch (error) {
    toast(error.message);
  }
}

/* ================= LIVE ================= */

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return toast(
      "Camera access is not available in this browser."
    );
  }

  try {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => {
        track.stop();
      });
    }

    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: true
    });

    const preview = $("cameraPreview");

    if (preview) {
      preview.srcObject = cameraStream;
    }

    setText("liveStatus", "Camera preview is ready.");

  } catch (error) {
    toast("Camera permission failed: " + error.message);
  }
}

async function createLive() {
  if (!requireLogin()) return;

  const title = $("liveTitle")?.value.trim() || "VAP LIVE";
  const button = $("goLiveBtn");

  setBusy(button, true, "Starting...");

  try {
    const result = await workerRequest(
      "/api/live/create",
      "POST",
      { title }
    );

    liveData = result;

    setText("liveState", "CREATED");

    setText(
      "liveStatus",
      "LIVE stream created. Use the RTMP ingest URL and stream key in an RTMP encoder to broadcast."
    );

    const box = $("liveStatus");

    if (box) {
      box.innerHTML = `
        <p>Stream created. To broadcast, use a compatible RTMP encoder.</p>

        <p><b>Ingest URL:</b><br>
          ${escapeHTML(result.ingestUrl || "")}
        </p>

        <p><b>Stream Key:</b><br>
          ${escapeHTML(result.streamKey || "")}
        </p>

        <p><b>Playback URL:</b><br>
          ${escapeHTML(result.playbackUrl || "")}
        </p>

        <p class="muted">
          Keep your stream key private. Camera preview alone does not broadcast to viewers.
        </p>
      `;
    }

    if ($("endLiveBtn")) {
      $("endLiveBtn").disabled = false;
    }

    toast("LIVE stream created.");

  } catch (error) {
    setText("liveStatus", error.message);
    toast(error.message);

  } finally {
    setBusy(button, false);
  }
}

async function endLive() {
  if (!liveData?.liveId) {
    return toast("No active LIVE stream found.");
  }

  try {
    await workerRequest(
      "/api/live/end",
      "POST",
      { liveId: liveData.liveId }
    );

    liveData = null;

    if (cameraStream) {
      cameraStream.getTracks().forEach(track => {
        track.stop();
      });

      cameraStream = null;
    }

    const preview = $("cameraPreview");

    if (preview) {
      preview.srcObject = null;
    }

    setText("liveState", "OFFLINE");
    setText("liveStatus", "LIVE stream ended.");

    if ($("endLiveBtn")) {
      $("endLiveBtn").disabled = true;
    }

    toast("LIVE ended.");

  } catch (error) {
    toast(error.message);
  }
}

async function loadLivePage() {
  if ($("giftsGrid")) {
    $("giftsGrid").innerHTML =
      '<p class="muted">Gift sending will be enabled after secure wallet gift transactions are connected.</p>';
  }
}

async function sendLiveChat() {
  toast("LIVE chat backend is not connected yet.");
}

/* ================= EVENTS ================= */

function bindEvents() {
  document.addEventListener("click", event => {
    const nav = event.target.closest("[data-page]");

    if (nav) {
      event.preventDefault();
      page(nav.dataset.page);
      return;
    }

    const close = event.target.closest("[data-close]");

    if (close) {
      hideModal(close.dataset.close);
      return;
    }

    const action = event.target.closest("[data-action]");

    if (action) {
      const type = action.dataset.action;
      const id = action.dataset.id;

      if (type === "like") likeVideo(id);
      if (type === "comment") commentVideo(id);
      if (type === "follow") followUser(action.dataset.user);
      if (type === "share") shareVideo(id);

      return;
    }

    const packageButton =
      event.target.closest("[data-package]");

    if (packageButton) {
      createCoinPayment(packageButton.dataset.package);
      return;
    }

    const approve = event.target.closest("[data-approve]");

    if (approve) {
      adminPaymentAction(
        approve.dataset.approve,
        "approve"
      );
      return;
    }

    const reject = event.target.closest("[data-reject]");

    if (reject) {
      adminPaymentAction(
        reject.dataset.reject,
        "reject"
      );
      return;
    }

    const openVideo =
      event.target.closest("[data-open-video]");

    if (openVideo) {
      page("feedPage");
      toast("Find this video in the feed.");
    }
  });

  $("authOpen")?.addEventListener("click", () => {
    if (currentUser) {
      signOut();
    } else {
      showModal("authModal");
    }
  });

  $("profileTop")?.addEventListener(
    "click",
    () => page("profilePage")
  );

  $("authForm")?.addEventListener(
    "submit",
    handleAuth
  );

  $("authSwitch")?.addEventListener("click", () => {
    setAuthMode(
      authMode === "login" ? "signup" : "login"
    );
  });

  $("searchOpen")?.addEventListener(
    "click",
    () => page("searchPage")
  );

  $("searchInput")?.addEventListener(
    "input",
    searchVideos
  );

  $("uploadBtn")?.addEventListener(
    "click",
    uploadVideo
  );

  $("submitPaymentReference")?.addEventListener(
    "click",
    submitPaymentReference
  );

  $("goLiveBtn")?.addEventListener(
    "click",
    createLive
  );

  $("endLiveBtn")?.addEventListener(
    "click",
    endLive
  );

  $("cameraSwitchBtn")?.addEventListener(
    "click",
    startCamera
  );

  $("sendLiveChatBtn")?.addEventListener(
    "click",
    sendLiveChat
  );

  $("refreshPaymentsBtn")?.addEventListener(
    "click",
    loadAdminPayments
  );

  document.querySelectorAll("[data-feed]").forEach(button => {
    button.addEventListener("click", () => {
      feedMode = button.dataset.feed;

      document.querySelectorAll("[data-feed]").forEach(item => {
        item.classList.toggle("active", item === button);
      });

      loadFeed();
    });
  });

  $("videoFile")?.addEventListener("change", event => {
    const file = event.target.files?.[0];
    setText("fileName", file ? file.name : "");
  });
}

/* ================= INITIALIZE ================= */

async function initialize() {
  if (
    !supabaseLib ||
    !SUPABASE_URL ||
    !SUPABASE_KEY ||
    SUPABASE_KEY.includes("PASTE_YOUR")
  ) {
    toast(
      "Supabase configuration is missing. Check config.js."
    );

    console.error(
      "VAP: Supabase configuration missing."
    );

    return;
  }

  db = supabaseLib.createClient(
    SUPABASE_URL,
    SUPABASE_KEY
  );

  bindEvents();
  setAuthMode("login");

  const { data, error } = await db.auth.getSession();

  if (error) {
    console.error("Session error:", error);
  }

  currentSession = data?.session || null;
  currentUser = currentSession?.user || null;

  if (currentUser) {
    await loadProfileData();
  }

  updateAuthUI();
  page("feedPage");

  db.auth.onAuthStateChange((_event, session) => {
    currentSession = session;
    currentUser = session?.user || null;

    setTimeout(async () => {
      if (currentUser) {
        await loadProfileData();
      } else {
        currentProfile = null;
      }

      updateAuthUI();
    }, 0);
  });

  console.log("VAP ULTIMATE V5 initialized.");
}

document.addEventListener(
  "DOMContentLoaded",
  initialize
);

})();
