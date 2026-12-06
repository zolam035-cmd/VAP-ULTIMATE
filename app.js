
/************************************************************
 * VAP ULTIMATE - APP.JS V6
 * Supabase + Cloudflare Worker + Mux
 * Comments System + Like + View Counters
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

const viewedVideoIds = new Set();

const PAGE_IDS = [
  "feedPage",
  "searchPage",
  "uploadPage",
  "livePage",
  "walletPage",
  "profilePage",
  "adminPage"
];

/* ================= HELPERS ================= */

function toast(message) {
  const el = $("toast");
  if (!el) {
    console.log(message);
    return;
  }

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
  $(id)?.classList.add("open");
}

function hideModal(id) {
  $(id)?.classList.remove("open");
}

function setBusy(button, busy, text) {
  if (!button) return;

  if (busy) {
    if (!button.dataset.oldText) {
      button.dataset.oldText = button.textContent;
    }

    button.disabled = true;
    button.textContent = text || "Please wait...";
  } else {
    button.disabled = false;

    if (button.dataset.oldText) {
      button.textContent = button.dataset.oldText;
      delete button.dataset.oldText;
    }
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
      data.error ||
      data.message ||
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

    if (el) {
      el.classList.toggle("active", id === pageId);
    }
  });

  document.querySelectorAll(
    ".nav-item, .nav-create, [data-page]"
  ).forEach(button => {
    if (button.dataset.page) {
      button.classList.toggle(
        "active",
        button.dataset.page === pageId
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

  if (error) {
    return toast(error.message);
  }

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

  if (!error) {
    currentProfile = data || null;
  }

  updateAuthUI();
}

async function loadProfile() {
  if (!currentUser) {
    setText(
      "profileContent",
      "Please sign in to view your profile."
    );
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

      <p class="muted">
        ${escapeHTML(currentUser.email)}
      </p>

      <p>
        ${escapeHTML(currentProfile?.bio || "Welcome to VAP!")}
      </p>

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
  if (!requireLogin()) return;

  const oldName = currentProfile?.display_name || "";

  const name = prompt(
    "Enter your display name:",
    oldName
  );

  if (!name?.trim()) return;

  const { error } = await db.from("profiles").upsert({
    id: currentUser.id,
    display_name: name.trim()
  });

  if (error) {
    return toast(error.message);
  }

  await loadProfile();

  toast("Profile updated.");
}

/* ================= PART 1 END ================= */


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
  } else if (window.Hls && window.Hls.isSupported()) {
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

function findVideoCard(videoId) {
  return Array.from(
    document.querySelectorAll(".video-card")
  ).find(card => card.dataset.videoId === videoId);
}

function updateCounterDisplay(videoId, counts) {
  const card = findVideoCard(videoId);
  if (!card) return;

  const likeCount = card.querySelector('[data-count="likes"]');
  const commentCount = card.querySelector('[data-count="comments"]');
  const viewCount = card.querySelector('[data-count="views"]');

  if (likeCount) likeCount.textContent = money(counts.likes);
  if (commentCount) commentCount.textContent = money(counts.comments);
  if (viewCount) viewCount.textContent = money(counts.views);
}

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

async function refreshLikeButton(videoId) {
  if (!currentUser) return;

  const card = findVideoCard(videoId);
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

/* ================= VIDEO VIEWS ================= */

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
    viewedVideoIds.delete(videoId);
    console.warn("View recording error:", error.message);
    return;
  }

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

  videos.forEach(video => feedObserver.observe(video));
}

/* ================= LOAD FEED ================= */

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

      if (followsResult.error) throw followsResult.error;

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

            <button data-action="like"
              data-id="${escapeHTML(video.id)}"
              data-liked="${liked ? "1" : "0"}"
              class="${liked ? "liked" : ""}">
              ❤️ <span data-count="likes">${money(count.likes)}</span>
            </button>

            <button data-action="comment"
              data-id="${escapeHTML(video.id)}">
              💬 <span data-count="comments">${money(count.comments)}</span>
            </button>

            <button data-action="follow"
              data-user="${escapeHTML(video.user_id)}">
              ＋
            </button>

            <button data-action="share"
              data-id="${escapeHTML(video.id)}">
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

/* ================= LIKE / UNLIKE ================= */

async function likeVideo(videoId) {
  if (!requireLogin()) return;

  const { data: existing, error: checkError } = await db
    .from("likes")
    .select("id")
    .eq("video_id", videoId)
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (checkError) return toast(checkError.message);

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

/* ================= COMMENTS SYSTEM ================= */

function commentVideo(videoId) {
  if (!requireLogin()) return;

  let modal = $("vapCommentsModal");

  if (!modal) {
    modal = document.createElement("div");
    modal.id = "vapCommentsModal";

    modal.style.cssText = `
      position:fixed;
      inset:0;
      z-index:99999;
      background:rgba(0,0,0,.85);
      display:flex;
      align-items:flex-end;
      justify-content:center;
    `;

    modal.innerHTML = `
      <div style="
        background:#171717;
        color:white;
        width:100%;
        max-width:600px;
        height:75vh;
        border-radius:18px 18px 0 0;
        display:flex;
        flex-direction:column;
        padding:16px;
        box-sizing:border-box;
      ">

        <div style="
          display:flex;
          justify-content:space-between;
          align-items:center;
          border-bottom:1px solid #444;
          padding-bottom:12px;
        ">
          <h3 style="margin:0">Comments</h3>

          <button type="button" id="vapCloseComments"
            style="background:none;color:white;border:0;font-size:26px">
            ×
          </button>
        </div>

        <div id="vapCommentsList" style="
          flex:1;
          overflow-y:auto;
          padding:12px 0;
        ">
          Loading comments...
        </div>

        <form id="vapCommentForm" style="
          display:flex;
          gap:8px;
          padding-top:12px;
          border-top:1px solid #444;
        ">
          <input id="vapCommentInput"
            type="text"
            maxlength="2000"
            placeholder="Write a comment..."
            required
            style="
              flex:1;
              min-width:0;
              padding:13px;
              border-radius:25px;
              border:1px solid #555;
              background:#292929;
              color:white;
              outline:none;
              font-size:15px;
            ">

          <button id="vapCommentSend"
            type="submit"
            style="
              padding:0 18px;
              border:0;
              border-radius:25px;
              background:#d6a52a;
              color:#111;
              font-weight:bold;
            ">
            Send
          </button>
        </form>
      </div>
    `;

    document.body.appendChild(modal);

    $("vapCloseComments").addEventListener("click", () => {
      modal.remove();
    });
  }

  modal.dataset.videoId = videoId;
  modal.style.display = "flex";

  loadComments(videoId);
}

async function loadComments(videoId) {
  const box = $("vapCommentsList");

  if (!box || !db) return;

  box.textContent = "Loading comments...";

  const { data, error } = await db
    .from("comments")
    .select("id,user_id,content,created_at")
    .eq("video_id", videoId)
    .order("created_at", { ascending: true });

  if (error) {
    box.textContent =
      "Could not load comments: " + error.message;

    console.error("Load comments error:", error);
    return;
  }

  if (!data?.length) {
    box.textContent =
      "No comments yet. Be the first to comment!";
    return;
  }

  box.innerHTML = data.map(comment => `
    <div style="
      padding:12px 8px;
      border-bottom:1px solid #333;
      overflow-wrap:anywhere;
    ">
      <b style="color:#e2b63e">
        @${escapeHTML(String(comment.user_id).slice(0, 8))}
      </b>

      <p style="margin:6px 0;color:white">
        ${escapeHTML(comment.content)}
      </p>

      <small style="color:#999">
        ${escapeHTML(
          comment.created_at
            ? new Date(comment.created_at).toLocaleString()
            : ""
        )}
      </small>
    </div>
  `).join("");

  box.scrollTop = box.scrollHeight;
}

async function postComment(event) {
  event.preventDefault();

  if (!requireLogin()) return;

  const modal = $("vapCommentsModal");
  const input = $("vapCommentInput");
  const button = $("vapCommentSend");

  const videoId = modal?.dataset.videoId;
  const content = input?.value.trim();

  if (!videoId || !content) return;

  button.disabled = true;
  button.textContent = "Sending...";

  try {
    const { error } = await db.from("comments").insert({
      video_id: videoId,
      user_id: currentUser.id,
      content
    });

    if (error) throw error;

    input.value = "";

    await loadComments(videoId);
    await refreshVideoStats(videoId);

    toast("Comment posted!");

  } catch (error) {
    toast("Comment error: " + error.message);
    console.error("Post comment error:", error);

  } finally {
    button.disabled = false;
    button.textContent = "Send";
    input?.focus();
  }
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

/* ================= PART 2 END ================= */



/* ================= VIDEO UPLOAD ================= */

async function uploadVideo(file, caption = "") {
  if (!requireLogin()) return;
  if (!file) return toast("Choose a video first.");

  if (!file.type.startsWith("video/")) {
    return toast("Please select a video file.");
  }

  if (file.size > 200 * 1024 * 1024) {
    return toast("Maximum video size is 200 MB.");
  }

  try {
    toast("Preparing video upload...");

    const upload = await workerRequest("/upload", {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type,
        caption
      })
    });

    const uploadUrl = upload.uploadUrl || upload.url;

    if (!uploadUrl) {
      throw new Error("Worker did not return an upload URL.");
    }

    const uploadResponse = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file
    });

    if (!uploadResponse.ok) {
      throw new Error("Video upload failed: " + uploadResponse.status);
    }

    const uploadId = upload.uploadId || upload.id;

    if (!uploadId) {
      throw new Error("Upload ID missing from Worker response.");
    }

    const { error } = await db.from("videos").insert({
      user_id: currentUser.id,
      caption,
      mux_upload_id: uploadId,
      status: "processing"
    });

    if (error) throw error;

    toast("Upload complete. Video is processing.");

    if ($("uploadCaption")) $("uploadCaption").value = "";
    if ($("videoFile")) $("videoFile").value = "";

    await loadFeed();

  } catch (error) {
    console.error("Upload error:", error);
    toast("Upload error: " + error.message);
  }
}

/* ================= DISCOVER ================= */

async function searchVideos(searchText) {
  const results = $("searchResults");
  if (!results || !db) return;

  const term = String(searchText || "").trim();

  if (!term) {
    results.innerHTML = "";
    return;
  }

  results.textContent = "Searching...";

  const { data, error } = await db
    .from("videos")
    .select("id,user_id,caption,playback_id,status,created_at")
    .eq("status", "ready")
    .ilike("caption", "%" + term + "%")
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    results.textContent = error.message;
    return;
  }

  if (!data?.length) {
    results.textContent = "No videos found.";
    return;
  }

  results.innerHTML = data.map(video => `
    <div class="panel">
      <p>${escapeHTML(video.caption || "Video")}</p>
      <small>@${escapeHTML(video.user_id.slice(0, 8))}</small>
      <button data-action="open-video"
        data-id="${escapeHTML(video.id)}">
        Open video
      </button>
    </div>
  `).join("");
}

/* ================= WALLET ================= */

async function loadWallet() {
  if (!currentUser || !db) return;

  const { data, error } = await db
    .from("wallets")
    .select("*")
    .eq("user_id", currentUser.id)
    .maybeSingle();

  if (error) {
    console.warn("Wallet error:", error.message);
    return;
  }

  const coins = Number(data?.coins || 0);
  const diamonds = Number(data?.diamonds || 0);

  if ($("walletCoins")) {
    $("walletCoins").textContent = money(coins);
  }

  if ($("walletDiamonds")) {
    $("walletDiamonds").textContent = money(diamonds);
  }
}

/* ================= COIN PACKAGES ================= */

const VAP_COIN_PACKAGES = [
  { coins: 100, price: 50 },
  { coins: 250, price: 100 },
  { coins: 600, price: 200 },
  { coins: 1500, price: 500 },
  { coins: 3500, price: 1000 }
];

function renderCoinPackages() {
  const box = $("coinPackages");
  if (!box) return;

  box.innerHTML = VAP_COIN_PACKAGES.map((pack, index) => `
    <div class="panel">
      <h3>🪙 ${money(pack.coins)} Coins</h3>
      <p>${money(pack.price)} ETB</p>
      <button data-action="buy-coins"
        data-index="${index}">
        Buy Coins
      </button>
    </div>
  `).join("");
}

/* ================= TELEBIRR PAYMENT ================= */

async function buyCoins(index) {
  if (!requireLogin()) return;

  const pack = VAP_COIN_PACKAGES[index];
  if (!pack) return;

  const transactionId = prompt(
    "Enter your Telebirr transaction/reference ID after payment:"
  );

  if (!transactionId?.trim()) return;

  try {
    const result = await workerRequest("/payments/create", {
      method: "POST",
      body: JSON.stringify({
        userId: currentUser.id,
        email: currentUser.email,
        coins: pack.coins,
        amount: pack.price,
        transactionId: transactionId.trim(),
        provider: "telebirr"
      })
    });

    if (result.success === false) {
      throw new Error(result.error || "Payment request failed.");
    }

    toast("Payment submitted. Waiting for admin approval.");

    await loadPaymentHistory();

  } catch (error) {
    console.error("Payment error:", error);
    toast("Payment error: " + error.message);
  }
}

async function loadPaymentHistory() {
  if (!currentUser || !db) return;

  const box = $("paymentHistory");
  if (!box) return;

  const { data, error } = await db
    .from("payment_orders")
    .select("*")
    .eq("user_id", currentUser.id)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    box.textContent = error.message;
    return;
  }

  if (!data?.length) {
    box.textContent = "No payment history.";
    return;
  }

  box.innerHTML = data.map(payment => `
    <div class="panel">
      <b>${money(payment.amount || 0)} ETB</b>
      <span>${escapeHTML(payment.status || "pending")}</span>
      <small>${escapeHTML(payment.created_at || "")}</small>
    </div>
  `).join("");
}

/* ================= ADMIN ================= */

function isAdmin() {
  return String(currentUser?.email || "").toLowerCase() ===
    String(cfg.ADMIN_EMAIL || "").toLowerCase();
}

async function loadAdmin() {
  if (!isAdmin()) {
    const box = $("adminPanel");
    if (box) box.textContent = "Admin access only.";
    return;
  }

  const box = $("adminPanel");
  if (!box) return;

  box.innerHTML = "Loading admin data...";

  try {
    const { data, error } = await db
      .from("payment_orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) throw error;

    box.innerHTML = `
      <h3>Payment Requests</h3>
      ${
        (data || []).map(payment => `
          <div class="panel">
            <p>Amount: ${money(payment.amount || 0)} ETB</p>
            <p>Status: ${escapeHTML(payment.status || "pending")}</p>
            <p>Reference: ${escapeHTML(payment.transaction_id || "")}</p>
            <p>User: ${escapeHTML(payment.user_id || "")}</p>

            ${
              payment.status === "pending"
                ? `
                  <button data-action="approve-payment"
                    data-id="${escapeHTML(payment.id)}">
                    Approve
                  </button>

                  <button data-action="reject-payment"
                    data-id="${escapeHTML(payment.id)}">
                    Reject
                  </button>
                `
                : ""
            }
          </div>
        `).join("")
      }
    `;

  } catch (error) {
    box.textContent = "Admin error: " + error.message;
  }
}

async function reviewPayment(paymentId, status) {
  if (!isAdmin()) return toast("Admin access only.");

  try {
    await workerRequest("/admin/payment-review", {
      method: "POST",
      body: JSON.stringify({
        paymentId,
        status,
        adminEmail: currentUser.email
      })
    });

    toast("Payment " + status + ".");
    await loadAdmin();

  } catch (error) {
    toast("Review error: " + error.message);
  }
}

/* ================= LIVE STREAM ================= */

async function startLive() {
  if (!requireLogin()) return;

  const title = prompt("Enter your LIVE title:");

  if (!title?.trim()) return;

  try {
    const result = await workerRequest("/live/create", {
      method: "POST",
      body: JSON.stringify({
        userId: currentUser.id,
        title: title.trim()
      })
    });

    if (result.success === false) {
      throw new Error(result.error || "Could not start LIVE.");
    }

    toast("LIVE session created.");

    if ($("liveStatus")) {
      $("liveStatus").textContent = "LIVE session created";
    }

  } catch (error) {
    toast("LIVE error: " + error.message);
  }
}

async function endLive() {
  if (!requireLogin()) return;

  try {
    await workerRequest("/live/end", {
      method: "POST",
      body: JSON.stringify({
        userId: currentUser.id
      })
    });

    toast("LIVE ended.");

    if ($("liveStatus")) {
      $("liveStatus").textContent = "Not live";
    }

  } catch (error) {
    toast("End LIVE error: " + error.message);
  }
}

/* ================= PAGE DATA ================= */

async function loadPageData(page) {
  if (page === "feed" || page === "home") {
    await loadFeed();
  }

  if (page === "wallet") {
    await loadWallet();
    renderCoinPackages();
    await loadPaymentHistory();
  }

  if (page === "admin") {
    await loadAdmin();
  }

  if (page === "profile") {
    await loadProfileData();
  }
}

/* ================= EVENT HANDLERS ================= */

function bindEvents() {
  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;

    const action = button.dataset.action;
    const videoId = button.dataset.id;

    if (action === "like") {
      await likeVideo(videoId);
    }

    if (action === "comment") {
      commentVideo(videoId);
    }

    if (action === "follow") {
      await followUser(button.dataset.user);
    }

    if (action === "share") {
      await shareVideo(videoId);
    }

    if (action === "buy-coins") {
      await buyCoins(Number(button.dataset.index));
    }

    if (action === "approve-payment") {
      await reviewPayment(videoId, "approved");
    }

    if (action === "reject-payment") {
      await reviewPayment(videoId, "rejected");
    }

    if (action === "start-live") {
      await startLive();
    }

    if (action === "end-live") {
      await endLive();
    }

    if (action === "open-video") {
      const video = await db.from("videos")
        .select("id")
        .eq("id", videoId)
        .maybeSingle();

      if (video.data) {
        feedMode = "for-you";
        navigate("feed");
        await loadFeed();
      }
    }
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "vapCommentForm") {
      postComment(event);
    }
  });

  const searchInput = $("searchInput");

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      searchVideos(searchInput.value);
    });
  }

  const uploadForm = $("uploadForm");

  if (uploadForm) {
    uploadForm.addEventListener("submit", event => {
      event.preventDefault();

      const file = $("videoFile")?.files?.[0];
      const caption = $("uploadCaption")?.value || "";

      uploadVideo(file, caption);
    });
  }

  document.querySelectorAll("[data-feed-mode]").forEach(button => {
    button.addEventListener("click", () => {
      feedMode = button.dataset.feedMode;
      loadFeed();
    });
  });

  document.querySelectorAll("[data-page]").forEach(button => {
    button.addEventListener("click", () => {
      navigate(button.dataset.page);
    });
  });
}

/* ================= INITIALIZE ================= */

async function initializeVAP() {
  if (!db) {
    console.error("Supabase is not configured.");
    toast("Set Supabase config.js first.");
    return;
  }

  bindEvents();

  try {
    const { data } = await db.auth.getSession();

    currentUser = data?.session?.user || null;

    updateAuthUI();

    if (currentUser) {
      await Promise.all([
        loadProfileData(),
        loadWallet()
      ]);
    }

    renderCoinPackages();

    await loadFeed();

    const params = new URLSearchParams(location.search);
    const sharedVideo = params.get("video");

    if (sharedVideo) {
      console.log("Shared video ID:", sharedVideo);
    }

  } catch (error) {
    console.error("VAP initialization error:", error);
    toast("App startup error: " + error.message);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeVAP);
} else {
  initializeVAP();
}

/* ================= END VAP APP.JS ================= */

})();
