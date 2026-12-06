/************************************************************
 * VAP ULTIMATE - APP.JS V7
 * PART 1/3
 * Supabase + Authentication + Navigation
 ************************************************************/

(() => {
"use strict";

/* ================= CONFIG ================= */

const cfg = window.VAP_CONFIG || {};

const SUPABASE_URL = cfg.SUPABASE_URL || "";
const SUPABASE_KEY = cfg.SUPABASE_ANON_KEY || "";
const WORKER_URL = (cfg.WORKER_URL || "").replace(/\/$/, "");

const $ = id => document.getElementById(id);
const $$ = selector => [...document.querySelectorAll(selector)];

let db = null;
let currentUser = null;
let currentProfile = null;
let currentPage = "feedPage";
let feedMode = "latest";
let activeVideoId = null;
let feedObserver = null;
let currentLiveSession = null;

const viewedVideoIds = new Set();
const likedVideoIds = new Set();
const followingIds = new Set();

/* ================= START SUPABASE ================= */

if (
  window.supabase &&
  typeof window.supabase.createClient === "function" &&
  SUPABASE_URL &&
  SUPABASE_KEY
) {
  db = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_KEY
  );
} else {
  console.error("VAP: Supabase configuration missing.");
}

/* ================= HELPERS ================= */

function showMessage(id, message, type = "info") {
  const el = $(id);
  if (!el) return;

  el.textContent = message;
  el.dataset.type = type;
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

function formatNumber(value) {
  return new Intl.NumberFormat().format(Number(value || 0));
}

function timeAgo(dateValue) {
  const date = new Date(dateValue);
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);

  if (!Number.isFinite(seconds)) return "";

  if (seconds < 60) return "Just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}

function showModal(id) {
  $(id)?.classList.add("open");
}

function hideModal(id) {
  $(id)?.classList.remove("open");
}

function setButtonLoading(button, loading, text = "Please wait...") {
  if (!button) return;

  if (loading) {
    button.dataset.oldText = button.textContent;
    button.textContent = text;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.oldText || button.textContent;
    button.disabled = false;
  }
}

/* ================= WORKER REQUEST ================= */

async function workerRequest(path, options = {}) {
  if (!WORKER_URL) {
    throw new Error("Cloudflare Worker URL is missing.");
  }

  const response = await fetch(WORKER_URL + path, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    body: options.body
      ? JSON.stringify(options.body)
      : undefined
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok || result.success === false) {
    throw new Error(
      result.error ||
      result.message ||
      "Server request failed."
    );
  }

  return result;
}

/* ================= AUTH MODE ================= */

let authMode = "login";

function setAuthMode(mode) {
  authMode = mode === "signup" ? "signup" : "login";

  const nameField = $("authName");
  const submit = $("authSubmit");
  const switchButton = $("authSwitch");

  if (nameField) {
    nameField.style.display =
      authMode === "signup" ? "block" : "none";
    nameField.required = authMode === "signup";
  }

  if (submit) {
    submit.textContent =
      authMode === "signup" ? "Create Account" : "Sign In";
  }

  if (switchButton) {
    switchButton.textContent =
      authMode === "signup"
        ? "Already have an account? Sign In"
        : "Create a new account";
  }

  showMessage("authMessage", "");
}

/* ================= AUTHENTICATION ================= */

async function handleAuth(event) {
  event?.preventDefault();

  if (!db) {
    showMessage(
      "authMessage",
      "Supabase is not configured. Check config.js.",
      "error"
    );
    return;
  }

  const name = $("authName")?.value.trim() || "";
  const email = $("authEmail")?.value.trim().toLowerCase() || "";
  const password = $("authPassword")?.value || "";
  const button = $("authSubmit");

  if (!email || !password) {
    showMessage("authMessage", "Email and password are required.", "error");
    return;
  }

  if (authMode === "signup" && !name) {
    showMessage("authMessage", "Please enter your name.", "error");
    return;
  }

  if (authMode === "signup" && password.length < 8) {
    showMessage("authMessage", "Password must be at least 8 characters.", "error");
    return;
  }

  setButtonLoading(button, true);

  try {
    let result;

    if (authMode === "signup") {
      result = await db.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: name,
            username: name.toLowerCase().replace(/\s+/g, "")
          }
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
      showMessage(
        "authMessage",
        "Account created. Check your email to confirm, then sign in.",
        "success"
      );
      return;
    }

    currentUser = result.data.user;
    await loadProfile();

    hideModal("authModal");
    updateAuthButton();

    await loadFeed();

  } catch (error) {
    console.error("VAP Auth:", error);

    showMessage(
      "authMessage",
      error.message || "Authentication failed.",
      "error"
    );
  } finally {
    setButtonLoading(button, false);
  }
}

/* ================= PROFILE ================= */

async function loadProfile() {
  if (!db || !currentUser) return null;

  try {
    const { data, error } = await db
      .from("profiles")
      .select("*")
      .eq("id", currentUser.id)
      .maybeSingle();

    if (error) throw error;

    if (!data) {
      const newProfile = {
        id: currentUser.id,
        username:
          currentUser.user_metadata?.username ||
          (currentUser.email || "user").split("@")[0],
        full_name:
          currentUser.user_metadata?.full_name || "VAP User"
      };

      const inserted = await db
        .from("profiles")
        .upsert(newProfile)
        .select()
        .single();

      if (inserted.error) throw inserted.error;
      currentProfile = inserted.data;
    } else {
      currentProfile = data;
    }

    return currentProfile;

  } catch (error) {
    console.error("Profile loading error:", error);
    return null;
  }
}

/* ================= AUTH BUTTON ================= */

function updateAuthButton() {
  const button = $("authOpen");
  if (!button) return;

  if (currentUser) {
    button.textContent = "Sign Out";
  } else {
    button.textContent = "Sign In";
  }
}

async function signOut() {
  if (!db) return;

  const { error } = await db.auth.signOut();

  if (error) {
    alert(error.message);
    return;
  }

  currentUser = null;
  currentProfile = null;

  likedVideoIds.clear();
  followingIds.clear();
  viewedVideoIds.clear();

  updateAuthButton();
  page("feedPage");
  await loadFeed();
}

/* ================= SESSION RESTORE ================= */

async function restoreSession() {
  if (!db) return;

  try {
    const { data, error } = await db.auth.getSession();
    if (error) throw error;

    currentUser = data.session?.user || null;

    if (currentUser) {
      await loadProfile();
    }

    updateAuthButton();

  } catch (error) {
    console.error("Session restore error:", error);
  }
}

/* ================= NAVIGATION ================= */

function page(pageId) {
  const target = $(pageId);
  if (!target) {
    console.warn("VAP page not found:", pageId);
    return;
  }

  $$(".page").forEach(section => {
    section.classList.remove("active");
  });

  target.classList.add("active");
  currentPage = pageId;

  $$("[data-page]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.page === pageId
    );
  });

  if (pageId === "feedPage") {
    loadFeed();
  }

  if (pageId === "profilePage") {
    loadMyProfile();
  }

  if (pageId === "walletPage") {
    loadWallet();
  }

  if (pageId === "adminPage") {
    loadAdmin();
  }
}

/* ================= MY PROFILE ================= */

async function loadMyProfile() {
  if (!currentUser) {
    page("feedPage");
    showModal("authModal");
    return;
  }

  await loadProfile();

  const name = $("profileName");
  const username = $("profileUsername");

  if (name) {
    name.textContent =
      currentProfile?.full_name || "VAP User";
  }

  if (username) {
    username.textContent =
      "@" + (currentProfile?.username || "user");
  }
      }
  /* ================= VIDEO FEED ================= */

async function loadFeed() {
  if (!db) return;

  const feed = $("feed");
  if (!feed) return;

  feed.innerHTML = `
    <div class="loading-state">
      Loading VAP videos...
    </div>
  `;

  try {
    let query = db
      .from("videos")
      .select(`
        id,
        user_id,
        caption,
        title,
        playback_id,
        status,
        created_at,
        profiles (
          username,
          full_name,
          avatar_url
        )
      `)
      .eq("status", "ready")
      .order("created_at", { ascending: false })
      .limit(30);

    if (feedMode === "following" && currentUser) {
      const { data: follows, error: followError } = await db
        .from("follows")
        .select("following_id")
        .eq("follower_id", currentUser.id);

      if (followError) throw followError;

      const ids = (follows || []).map(item => item.following_id);

      if (!ids.length) {
        feed.innerHTML = `<div class="empty-state">Follow creators to see their videos here.</div>`;
        return;
      }

      query = query.in("user_id", ids);
    }

    const { data, error } = await query;

    if (error) throw error;

    if (!data?.length) {
      feed.innerHTML = `
        <div class="empty-state">
          <h3>No videos yet</h3>
          <p>Be the first to upload a video to VAP!</p>
        </div>
      `;
      return;
    }

    renderFeed(data);

  } catch (error) {
    console.error("Feed error:", error);
    feed.innerHTML = `
      <div class="empty-state">
        <p>Could not load videos.</p>
        <small>${escapeHTML(error.message)}</small>
      </div>
    `;
  }
}

/* ================= RENDER VIDEOS ================= */

function renderFeed(videos) {
  const feed = $("feed");
  if (!feed) return;

  feed.innerHTML = videos.map(video => {
    const profile = video.profiles || {};
    const username = profile.username || "vap_user";
    const creatorName = profile.full_name || username;
    const playback = video.playback_id
      ? `https://stream.mux.com/${encodeURIComponent(video.playback_id)}.m3u8`
      : "";

    return `
      <article class="video-card"
        data-video-id="${escapeHTML(video.id)}"
        data-user-id="${escapeHTML(video.user_id)}">

        <video
          class="feed-video"
          playsinline
          webkit-playsinline
          muted
          loop
          preload="metadata"
          data-playback="${escapeHTML(playback)}">
        </video>

        <div class="video-overlay">
          <div class="video-info">
            <div class="creator-name">
              @${escapeHTML(username)}
            </div>

            <div class="creator-full-name">
              ${escapeHTML(creatorName)}
            </div>

            <p class="video-caption">
              ${escapeHTML(video.caption || video.title || "")}
            </p>
          </div>

          <div class="video-actions">
            <button data-action="like"
              data-id="${escapeHTML(video.id)}"
              aria-label="Like">
              ❤️
              <span class="like-count">0</span>
            </button>

            <button data-action="comment"
              data-id="${escapeHTML(video.id)}"
              aria-label="Comment">
              💬
              <span class="comment-count">0</span>
            </button>

            <button data-action="share"
              data-id="${escapeHTML(video.id)}"
              aria-label="Share">
              ↗
              <span>Share</span>
            </button>

            <button data-action="follow"
              data-id="${escapeHTML(video.user_id)}"
              aria-label="Follow">
              ➕
              <span>Follow</span>
            </button>
          </div>
        </div>
      </article>
    `;
  }).join("");

  setupFeedObserver();
  loadVideoStats(videos);
  loadUserLikes(videos);
  loadFollowingStatus(videos);
}

/* ================= VIDEO PLAYBACK ================= */

function setupFeedObserver() {
  if (feedObserver) {
    feedObserver.disconnect();
  }

  const feed = $("feed");
  if (!feed) return;

  feedObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      const video = entry.target.querySelector("video");
      if (!video) return;

      if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
        $$(".feed-video").forEach(other => {
          if (other !== video) other.pause();
        });

        activeVideoId = entry.target.dataset.videoId;

        if (!video.src) {
          const playback = video.dataset.playback;

          if (playback && window.Hls && Hls.isSupported()) {
            const hls = new Hls({
              enableWorker: true,
              maxBufferLength: 20
            });

            hls.loadSource(playback);
            hls.attachMedia(video);
            video._vapHls = hls;
          } else if (playback && video.canPlayType("application/vnd.apple.mpegurl")) {
            video.src = playback;
          }
        }

        video.play().catch(() => {
          video.muted = true;
        });

        countVideoView(entry.target.dataset.videoId);

      } else {
        video.pause();
      }
    });
  }, {
    root: feed,
    threshold: [0.65, 0.85]
  });

  $$(".video-card").forEach(card => {
    feedObserver.observe(card);
  });
}

/* ================= VIEW COUNTER ================= */

async function countVideoView(videoId) {
  if (!db || !currentUser || viewedVideoIds.has(videoId)) return;

  viewedVideoIds.add(videoId);

  const { error } = await db
    .from("video_views")
    .upsert({
      video_id: videoId,
      user_id: currentUser.id
    }, {
      onConflict: "video_id,user_id",
      ignoreDuplicates: true
    });

  if (error) {
    console.warn("View count:", error.message);
  }
}

/* ================= VIDEO STATISTICS ================= */

async function loadVideoStats(videos) {
  if (!db || !videos?.length) return;

  const ids = videos.map(video => video.id);

  const { data, error } = await db
    .from("video_stats")
    .select("video_id,like_count,comment_count,view_count")
    .in("video_id", ids);

  if (error) {
    console.warn("Video stats:", error.message);
    return;
  }

  (data || []).forEach(stat => {
    const card = document.querySelector(
      `.video-card[data-video-id="${CSS.escape(stat.video_id)}"]`
    );

    if (!card) return;

    card.querySelector(".like-count").textContent =
      formatNumber(stat.like_count);

    card.querySelector(".comment-count").textContent =
      formatNumber(stat.comment_count);
  });
}

/* ================= LOAD LIKES ================= */

async function loadUserLikes(videos) {
  if (!db || !currentUser) return;

  const ids = videos.map(video => video.id);

  const { data, error } = await db
    .from("likes")
    .select("video_id")
    .eq("user_id", currentUser.id)
    .in("video_id", ids);

  if (error) return;

  (data || []).forEach(item => {
    likedVideoIds.add(item.video_id);
  });

  updateLikeButtons();
}

function updateLikeButtons() {
  $$('[data-action="like"]').forEach(button => {
    const liked = likedVideoIds.has(button.dataset.id);
    button.classList.toggle("liked", liked);
  });
}

/* ================= LIKE / UNLIKE ================= */

async function toggleLike(videoId) {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  const alreadyLiked = likedVideoIds.has(videoId);

  if (alreadyLiked) {
    const { error } = await db
      .from("likes")
      .delete()
      .eq("video_id", videoId)
      .eq("user_id", currentUser.id);

    if (error) {
      alert(error.message);
      return;
    }

    likedVideoIds.delete(videoId);

  } else {
    const { error } = await db
      .from("likes")
      .insert({
        video_id: videoId,
        user_id: currentUser.id
      });

    if (error) {
      alert(error.message);
      return;
    }

    likedVideoIds.add(videoId);
  }

  updateLikeButtons();
  loadVideoStats([{ id: videoId }]);
}

/* ================= FOLLOW ================= */

async function loadFollowingStatus(videos) {
  if (!db || !currentUser) return;

  const creatorIds = [
    ...new Set(videos.map(video => video.user_id))
  ].filter(id => id !== currentUser.id);

  if (!creatorIds.length) return;

  const { data, error } = await db
    .from("follows")
    .select("following_id")
    .eq("follower_id", currentUser.id)
    .in("following_id", creatorIds);

  if (error) return;

  (data || []).forEach(item => {
    followingIds.add(item.following_id);
  });

  updateFollowButtons();
}

function updateFollowButtons() {
  $$('[data-action="follow"]').forEach(button => {
    const following = followingIds.has(button.dataset.id);

    button.innerHTML = following
      ? "✓<span>Following</span>"
      : "➕<span>Follow</span>";
  });
}

async function toggleFollow(userId) {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  if (userId === currentUser.id) return;

  const following = followingIds.has(userId);

  if (following) {
    const { error } = await db
      .from("follows")
      .delete()
      .eq("follower_id", currentUser.id)
      .eq("following_id", userId);

    if (error) return alert(error.message);

    followingIds.delete(userId);

  } else {
    const { error } = await db
      .from("follows")
      .insert({
        follower_id: currentUser.id,
        following_id: userId
      });

    if (error) return alert(error.message);

    followingIds.add(userId);
  }

  updateFollowButtons();
}

/* ================= SHARE VIDEO ================= */

async function shareVideo(videoId) {
  const url = `${location.origin}${location.pathname}?video=${encodeURIComponent(videoId)}`;

  try {
    if (navigator.share) {
      await navigator.share({
        title: "VAP Video",
        text: "Watch this video on VAP!",
        url
      });
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(url);
      alert("Video link copied!");
    } else {
      prompt("Copy video link:", url);
    }
  } catch (error) {
    if (error.name !== "AbortError") {
      console.warn("Share error:", error);
    }
  }
}

/* ================= COMMENTS ================= */

async function openComments(videoId) {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  let modal = $("commentsModal");

  if (!modal) {
    modal = document.createElement("div");
    modal.id = "commentsModal";
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal-content comments-panel">
        <button class="modal-close" data-close="commentsModal">✕</button>
        <h3>Comments</h3>
        <div id="commentsList"></div>
        <form id="commentForm">
          <input id="commentInput"
            placeholder="Write a comment..."
            maxlength="1000"
            required>
          <button type="submit">Send</button>
        </form>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener("click", event => {
      if (event.target === modal) hideModal("commentsModal");
      if (event.target.closest('[data-close="commentsModal"]')) {
        hideModal("commentsModal");
      }
    });

    $("commentForm").addEventListener("submit", submitComment);
  }

  modal.dataset.videoId = videoId;
  showModal("commentsModal");
  await loadComments(videoId);
}

async function loadComments(videoId) {
  const list = $("commentsList");
  if (!list) return;

  list.innerHTML = "Loading comments...";

  const { data, error } = await db
    .from("comments")
    .select(`
      id,
      content,
      created_at,
      profiles(username,full_name)
    `)
    .eq("video_id", videoId)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    list.textContent = error.message;
    return;
  }

  if (!data?.length) {
    list.innerHTML = "<p>No comments yet. Be the first!</p>";
    return;
  }

  list.innerHTML = data.map(comment => `
    <div class="comment-item">
      <strong>@${escapeHTML(comment.profiles?.username || "user")}</strong>
      <p>${escapeHTML(comment.content)}</p>
      <small>${timeAgo(comment.created_at)}</small>
    </div>
  `).join("");
}

async function submitComment(event) {
  event.preventDefault();

  if (!currentUser) return;

  const modal = $("commentsModal");
  const videoId = modal?.dataset.videoId;
  const input = $("commentInput");
  const content = input?.value.trim();

  if (!videoId || !content) return;

  const { error } = await db
    .from("comments")
    .insert({
      video_id: videoId,
      user_id: currentUser.id,
      content
    });

  if (error) {
    alert(error.message);
    return;
  }

  input.value = "";
  await loadComments(videoId);
  await loadVideoStats([{ id: videoId }]);
  }
  /* ================= VIDEO UPLOAD ================= */

async function uploadVideo() {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  const file = $("videoFile")?.files?.[0];
  const title = $("videoTitle")?.value.trim() || "";

  if (!file) {
    showMessage("uploadStatus", "Choose a video first.", "error");
    return;
  }

  if (!file.type.startsWith("video/")) {
    showMessage("uploadStatus", "Please choose a video file.", "error");
    return;
  }

  if (file.size > 100 * 1024 * 1024) {
    showMessage("uploadStatus", "Maximum video size is 100 MB.", "error");
    return;
  }

  const button = $("uploadBtn");
  setButtonLoading(button, true, "Uploading...");

  try {
    /*
      Worker must support:
      POST /upload
      JSON: { filename, contentType, title }
      Response: { uploadUrl, uploadId }
    */

    const upload = await workerRequest("/upload", {
      method: "POST",
      body: {
        filename: file.name,
        contentType: file.type,
        title
      }
    });

    const uploadUrl = upload.uploadUrl || upload.url;
    const uploadId = upload.uploadId || upload.id;

    if (!uploadUrl || !uploadId) {
      throw new Error("Worker did not return uploadUrl and uploadId.");
    }

    const uploadResponse = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type
      },
      body: file
    });

    if (!uploadResponse.ok) {
      throw new Error("Video upload to storage failed.");
    }

    const { error } = await db
      .from("videos")
      .insert({
        user_id: currentUser.id,
        title,
        caption: title,
        mux_upload_id: uploadId,
        status: "processing"
      });

    if (error) throw error;

    showMessage(
      "uploadStatus",
      "Video uploaded. Processing will begin shortly.",
      "success"
    );

    $("videoFile").value = "";
    if ($("videoTitle")) $("videoTitle").value = "";

    page("feedPage");

  } catch (error) {
    console.error("Upload error:", error);
    showMessage("uploadStatus", error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

/* ================= SEARCH ================= */

let searchTimer = null;

async function searchVideos(term) {
  if (!db) return;

  const query = term.trim();
  const results = $("searchResults");

  if (!results) return;

  if (!query) {
    results.innerHTML = "";
    return;
  }

  results.innerHTML = "Searching...";

  const { data, error } = await db
    .from("videos")
    .select(`
      id,
      title,
      caption,
      playback_id,
      user_id,
      profiles(username,full_name)
    `)
    .eq("status", "ready")
    .or(`title.ilike.%${query}%,caption.ilike.%${query}%`)
    .limit(30);

  if (error) {
    results.textContent = error.message;
    return;
  }

  if (!data?.length) {
    results.innerHTML = "<p>No videos found.</p>";
    return;
  }

  results.innerHTML = data.map(video => `
    <button class="search-result"
      data-open-video="${escapeHTML(video.id)}">
      <strong>${escapeHTML(video.title || video.caption || "VAP Video")}</strong>
      <small>@${escapeHTML(video.profiles?.username || "user")}</small>
    </button>
  `).join("");
}

/* ================= WALLET ================= */

async function loadWallet() {
  if (!currentUser || !db) {
    showModal("authModal");
    return;
  }

  const { data, error } = await db
    .from("wallets")
    .select("coins,diamonds")
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.warn("Wallet:", error.message);
    return;
  }

  if ($("walletCoins")) {
    $("walletCoins").textContent = formatNumber(data?.coins || 0);
  }

  if ($("walletDiamonds")) {
    $("walletDiamonds").textContent = formatNumber(data?.diamonds || 0);
  }

  loadCoinPackages();
  loadPaymentHistory();
}

async function loadCoinPackages() {
  const container = $("coinPackages");
  if (!container) return;

  const { data, error } = await db
    .from("coin_packages")
    .select("*")
    .eq("active", true)
    .order("price_etb", { ascending: true });

  if (error) {
    container.innerHTML = "<p>Could not load coin packages.</p>";
    return;
  }

  if (!data?.length) {
    container.innerHTML = "<p>No coin packages available.</p>";
    return;
  }

  container.innerHTML = data.map(pkg => `
    <button class="coin-package"
      data-buy-package="${escapeHTML(pkg.id)}">
      <strong>${formatNumber(pkg.coins)} Coins</strong>
      <span>${formatNumber(pkg.price_etb)} ETB</span>
    </button>
  `).join("");
}

async function buyCoinPackage(packageId) {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  const { data: pkg, error } = await db
    .from("coin_packages")
    .select("*")
    .eq("id", packageId)
    .single();

  if (error) {
    alert(error.message);
    return;
  }

  if ($("selectedPackage")) {
    $("selectedPackage").value = packageId;
  }

  const amount = $("paymentAmount");
  if (amount) amount.value = pkg.price_etb;

  showMessage(
    "paymentStatus",
    `Selected ${pkg.coins} coins. Follow the payment instructions and submit your reference.`,
    "success"
  );
}

/* ================= PAYMENT REQUEST ================= */

async function submitPaymentReference() {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  const packageId = $("selectedPackage")?.value;
  const reference = $("paymentReference")?.value.trim();

  if (!packageId) {
    showMessage("paymentStatus", "Choose a coin package first.", "error");
    return;
  }

  if (!reference) {
    showMessage("paymentStatus", "Enter your payment reference.", "error");
    return;
  }

  try {
    const result = await workerRequest("/payments/create", {
      method: "POST",
      body: {
        userId: currentUser.id,
        packageId,
        transactionReference: reference
      }
    });

    showMessage(
      "paymentStatus",
      result.message || "Payment submitted for admin review.",
      "success"
    );

    $("paymentReference").value = "";
    await loadPaymentHistory();

  } catch (error) {
    showMessage("paymentStatus", error.message, "error");
  }
}

async function loadPaymentHistory() {
  if (!currentUser || !db) return;

  const container = $("paymentHistory");
  if (!container) return;

  const { data, error } = await db
    .from("payment_orders")
    .select("*")
    .eq("user_id", currentUser.id)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    container.textContent = error.message;
    return;
  }

  container.innerHTML = (data || []).map(payment => `
    <div class="payment-row">
      <strong>${escapeHTML(payment.status || "pending")}</strong>
      <span>${escapeHTML(payment.transaction_reference || "")}</span>
    </div>
  `).join("") || "<p>No payment history.</p>";
}

/* ================= ADMIN ================= */

async function loadAdmin() {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  if (currentUser.email !== "zolam035@gmail.com") {
    page("feedPage");
    alert("Admin access only.");
    return;
  }

  await loadAdminPayments();
}

async function loadAdminPayments() {
  const container = $("adminPayments");
  if (!container) return;

  container.textContent = "Loading payments...";

  try {
    const result = await workerRequest("/admin/payments", {
      method: "GET"
    });

    const payments = result.payments || [];

    if (!payments.length) {
      container.innerHTML = "<p>No pending payments.</p>";
      return;
    }

    container.innerHTML = payments.map(payment => `
      <div class="admin-payment">
        <p>${escapeHTML(payment.email || payment.user_id || "User")}</p>
        <p>${escapeHTML(payment.transaction_reference || "")}</p>
        <p>${escapeHTML(payment.status || "pending")}</p>

        <button data-payment-action="approve"
          data-payment-id="${escapeHTML(payment.id)}">
          Approve
        </button>

        <button data-payment-action="reject"
          data-payment-id="${escapeHTML(payment.id)}">
          Reject
        </button>
      </div>
    `).join("");

  } catch (error) {
    container.textContent = error.message;
  }
}

async function reviewPayment(paymentId, action) {
  try {
    await workerRequest("/admin/payments/review", {
      method: "POST",
      body: {
        paymentId,
        action
      }
    });

    alert("Payment review submitted.");
    await loadAdminPayments();

  } catch (error) {
    alert(error.message);
  }
}

/* ================= LIVE SESSION ================= */

async function startLive() {
  if (!currentUser) {
    showModal("authModal");
    return;
  }

  try {
    const title = $("liveTitle")?.value.trim() || "VAP LIVE";

    const result = await workerRequest("/live/create", {
      method: "POST",
      body: {
        userId: currentUser.id,
        title
      }
    });

    currentLiveSession = result.session || result;

    const status = $("liveStatus");
    if (status) {
      status.textContent =
        "LIVE session created. Streaming connection must be configured.";
    }

    if ($("liveState")) {
      $("liveState").textContent = "Session created";
    }

    alert(
      "LIVE session created. Camera preview is not the same as broadcasting."
    );

  } catch (error) {
    showMessage("liveStatus", error.message, "error");
  }
}

async function endLive() {
  if (!currentLiveSession) return;

  try {
    const id =
      currentLiveSession.id ||
      currentLiveSession.sessionId;

    await workerRequest("/live/end", {
      method: "POST",
      body: { sessionId: id }
    });

    currentLiveSession = null;

    if ($("liveStatus")) {
      $("liveStatus").textContent = "LIVE session ended.";
    }

    if ($("liveState")) {
      $("liveState").textContent = "Offline";
    }

  } catch (error) {
    showMessage("liveStatus", error.message, "error");
  }
}

/* ================= EVENT LISTENERS ================= */

function bindEvents() {

  $("authOpen")?.addEventListener("click", () => {
    if (currentUser) {
      signOut();
    } else {
      setAuthMode("login");
      showModal("authModal");
    }
  });

  $("authForm")?.addEventListener("submit", handleAuth);

  $("authSwitch")?.addEventListener("click", () => {
    setAuthMode(authMode === "login" ? "signup" : "login");
  });

  $$("[data-close]").forEach(button => {
    button.addEventListener("click", () => {
      hideModal(button.dataset.close);
    });
  });

  $$("[data-page]").forEach(button => {
    button.addEventListener("click", () => {
      page(button.dataset.page);
    });
  });

  $$("[data-feed]").forEach(button => {
    button.addEventListener("click", () => {
      feedMode = button.dataset.feed || "latest";

      $$("[data-feed]").forEach(item => {
        item.classList.toggle("active", item === button);
      });

      loadFeed();
    });
  });

  $("uploadBtn")?.addEventListener("click", uploadVideo);

  $("searchInput")?.addEventListener("input", event => {
    clearTimeout(searchTimer);

    searchTimer = setTimeout(() => {
      searchVideos(event.target.value);
    }, 350);
  });

  $("submitPaymentReference")?.addEventListener(
    "click",
    submitPaymentReference
  );

  $("refreshPaymentsBtn")?.addEventListener(
    "click",
    loadAdminPayments
  );

  $("goLiveBtn")?.addEventListener("click", startLive);
  $("endLiveBtn")?.addEventListener("click", endLive);

  document.addEventListener("click", event => {

    const action = event.target.closest("[data-action]");

    if (action) {
      const type = action.dataset.action;
      const id = action.dataset.id;

      if (type === "like") toggleLike(id);
      if (type === "comment") openComments(id);
      if (type === "share") shareVideo(id);
      if (type === "follow") toggleFollow(id);
    }

    const packageButton = event.target.closest("[data-buy-package]");
    if (packageButton) {
      buyCoinPackage(packageButton.dataset.buyPackage);
    }

    const paymentButton = event.target.closest("[data-payment-action]");
    if (paymentButton) {
      reviewPayment(
        paymentButton.dataset.paymentId,
        paymentButton.dataset.paymentAction
      );
    }

    const videoResult = event.target.closest("[data-open-video]");
    if (videoResult) {
      page("feedPage");
      alert("Refresh the feed to locate this video.");
    }
  });

  $("searchOpen")?.addEventListener("click", () => {
    page("searchPage");
    $("searchInput")?.focus();
  });

  $("cameraSwitchBtn")?.addEventListener("click", async () => {
    alert("Camera switching requires a configured live streaming publisher.");
  });
}

/* ================= AUTH STATE CHANGES ================= */

function watchAuthChanges() {
  if (!db) return;

  db.auth.onAuthStateChange(async (_event, session) => {
    currentUser = session?.user || null;

    if (currentUser) {
      await loadProfile();
    } else {
      currentProfile = null;
    }

    updateAuthButton();
  });
}

/* ================= APP START ================= */

async function initVAP() {
  console.log("VAP ULTIMATE V7 starting...");

  if (!db) {
    console.error(
      "VAP cannot start: check SUPABASE_URL and SUPABASE_ANON_KEY in config.js"
    );
    return;
  }

  bindEvents();

  await restoreSession();

  watchAuthChanges();

  updateAuthButton();

  await loadFeed();

  console.log("VAP ULTIMATE V7 initialized.");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initVAP);
} else {
  initVAP();
}

})();
