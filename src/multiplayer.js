/* Multiplayer support for the modified city simulator.
 *
 * GitHub Pages serves the website. Cloudflare Workers + Durable Objects provide
 * the shared WebSocket channels used for online rooms and matchmaking.
 */
import * as Messages from './messages.ts';

var MAX_PLAYERS = 20;
var ROOM_PREFIX = 'multiplayercity-room-v1-';
var COLORS = ['#e63946', '#4361ee', '#2a9d8f', '#f4a261'];
var colorForPlayer = function(index) {
  if (index < COLORS.length) return COLORS[index];
  return 'hsl(' + Math.round((index * 137.508) % 360) + ', 68%, 43%)';
};
var GOAL_POPULATION = {town: 2001, city: 10001};

var WORKER_SOCKET_URL = 'wss://multiplayersystems.joethecoolest12.workers.dev/channel';

function WorkerChannel(name) {
  this.name = name;
  this.onmessage = null;
  this.closed = false;
  this.queue = [];
  var url = new URL(WORKER_SOCKET_URL);
  url.searchParams.set('name', name);
  this.socket = new WebSocket(url.toString());
  var self = this;
  this.socket.addEventListener('open', function() {
    while (!self.closed && self.queue.length && self.socket.readyState === WebSocket.OPEN) {
      self.socket.send(self.queue.shift());
    }
  });
  this.socket.addEventListener('message', function(event) {
    var data;
    try { data = JSON.parse(event.data); }
    catch (error) { return; }
    if (typeof self.onmessage === 'function') self.onmessage({data: data});
  });
  this.socket.addEventListener('close', function() {
    self.closed = true;
  });
}
WorkerChannel.prototype.postMessage = function(data) {
  if (this.closed) return;
  var payload = JSON.stringify(data);
  if (this.socket.readyState === WebSocket.OPEN) this.socket.send(payload);
  else if (this.socket.readyState === WebSocket.CONNECTING) this.queue.push(payload);
};
WorkerChannel.prototype.close = function() {
  this.closed = true;
  this.queue.length = 0;
  if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close();
};

function createChannel(name) {
  var hostname = window.location.hostname;
  var privateHost = hostname.indexOf('10.') === 0 || hostname.indexOf('192.168.') === 0 || /^172\\.(1[6-9]|2[0-9]|3[01])\\./.test(hostname);
  var localHttp = window.location.protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || privateHost);
  if (localHttp && privateHost) return new LanChannel(name);
  if (window.location.protocol === 'https:') return new WorkerChannel(name);
  return new BroadcastChannel(name);
}

var makeCode = function() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
};

var safeText = function(value) {
  return String(value).replace(/[&<>"']/g, function(character) {
    return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character];
  });
};

function MultiplayerLobby(startGame) {
  this.startGame = startGame;
  this.room = null;
  this.channel = null;
  this.playerId = makeCode() + Date.now().toString(36);
  this.players = [];
  this.isHost = false;
  this.started = false;
  this.mode = 'cooperate';
  this.goal = 'town';
  this.countdown = null;
  this.game = null;
  this.cursorLayer = null;
  this.cursorNodes = {};
  this.remoteCursorPositions = {};
  this.spectators = Object.create(null);
  this.spectatingPlayerId = null;
  this.eliminated = false;
  this.finished = false;
  this.matchStartedAt = 0;
  this.ownSpectateSnapshot = null;
  this.roundEnded = false;
  this.currentCityGame = false;
  this.noticeTimer = null;
  this.lastPointerSent = 0;
  this.lastProgressSent = 0;
  this._installUI();
}

MultiplayerLobby.prototype._installUI = function() {
  var splash = document.getElementById('splash');
  if (!splash) return;

  var launch = document.createElement('button');
  launch.id = 'multiplayerLaunch';
  launch.className = 'width140 block margin10';
  launch.type = 'button';
  launch.textContent = 'Multiplayer';
  var splashButtons = document.getElementById('splashButtons');
  var issuesButton = document.getElementById('splashIssues');
  if (issuesButton && issuesButton.parentNode === splashButtons) {
    splashButtons.insertBefore(launch, issuesButton);
  } else {
    splashButtons.appendChild(launch);
  }
  launch.addEventListener('click', function() {
    document.getElementById('splash').style.display = 'none';
    document.getElementById('multiplayerMenu').classList.remove('hidden');
    document.getElementById('playerName').focus();
  });

  document.getElementById('cancelMultiplayer').addEventListener('click', function() {
    document.getElementById('multiplayerMenu').classList.add('hidden');
    document.getElementById('splash').style.display = 'block';
  });
  document.getElementById('multiplayerForm').addEventListener('change', this._updateOptions.bind(this));
  document.getElementById('multiplayerForm').addEventListener('submit', this._submit.bind(this));
  document.getElementById('leaveLobby').addEventListener('click', this.leave.bind(this));
  document.getElementById('startLobbyGame').addEventListener('click', this.start.bind(this));
  document.getElementById('invitePlayersButton').addEventListener('click', this.inviteCurrentGame.bind(this));
  document.getElementById('closeInvitePanel').addEventListener('click', function() { document.getElementById('invitePanel').classList.add('hidden'); });
  document.getElementById('copyInviteCode').addEventListener('click', this._copyInviteCode.bind(this));
  document.getElementById('spectatePlayerButton').addEventListener('click', this._startSpectating.bind(this));
  document.getElementById('returnToOwnCityButton').addEventListener('click', this._returnToOwnCity.bind(this));
  document.getElementById('returnToHomeButton').addEventListener('click', function() { window.location.reload(); });
  document.querySelectorAll('.disasterAction').forEach(function(button) {
    button.addEventListener('click', this._sendDisaster.bind(this, button.getAttribute('data-disaster')));
  }, this);
  this._updateOptions();
};

MultiplayerLobby.prototype._updateOptions = function() {
  var type = document.querySelector('input[name="matchType"]:checked').value;
  var joining = type === 'join';
  var versus = !joining && document.querySelector('input[name="multiplayerMode"]:checked').value === 'versus';
  var population = versus && document.querySelector('input[name="versusGoal"]:checked').value === 'population';
  var populationRule = population ? document.querySelector('input[name="populationRule"]:checked').value : 'timed';
  var goal = versus ? document.querySelector('input[name="versusGoal"]:checked').value : '';
  var timedRace = versus && (goal === 'town' || goal === 'city' || (goal === 'population' && populationRule === 'target'));
  document.getElementById('lobbyCodeRow').classList.toggle('hidden', !joining);
  document.getElementById('multiplayerModeOptions').classList.toggle('hidden', joining);
  document.getElementById('versusOptions').classList.toggle('hidden', !versus);
  document.getElementById('populationRuleOptions').classList.toggle('hidden', !population);
  document.getElementById('timeLimitRow').classList.toggle('hidden', !population || populationRule !== 'timed');
  document.getElementById('populationTargetRow').classList.toggle('hidden', !population || populationRule !== 'target');
  document.getElementById('goalTimeLimitOptions').classList.toggle('hidden', !timedRace);
  document.getElementById('goalTimeLimitInputRow').classList.toggle('hidden', !timedRace || !document.getElementById('goalTimeLimitEnabled').checked);
  document.getElementById('startMultiplayer').textContent = joining ? 'Join lobby' : 'Create lobby';
};

MultiplayerLobby.prototype._submit = function(event) {
  event.preventDefault();
  var name = document.getElementById('playerName').value.trim();
  if (!name) return this._status('Choose a player name first.');
  if (/^[\s\u0000-\u001f]+$/.test(name) || name.length > 15) return this._status('Use a name with 1–15 visible characters.');
  this.name = name;
  var type = document.querySelector('input[name="matchType"]:checked').value;
  if (type === 'host') {
    this.mode = document.querySelector('input[name="multiplayerMode"]:checked').value;
    this.goal = document.querySelector('input[name="versusGoal"]:checked').value;
    this.timeLimit = 10 * 60;
    this.timeLimitEnabled = false;
    this.populationTarget = 10000;
    if (this.mode === 'versus' && this.goal === 'population') {
      var populationRule = document.querySelector('input[name="populationRule"]:checked').value;
      if (populationRule === 'target') {
        this.goal = 'population-target';
        var populationTargetInput = document.getElementById('populationTarget');
        var populationTarget = Number(populationTargetInput.value);
        if (populationTargetInput.value.trim() === '' || !Number.isInteger(populationTarget) || populationTarget < 1 || populationTarget > 1000000) {
          populationTargetInput.setCustomValidity('Enter a whole number from 1 to 1,000,000.');
          populationTargetInput.reportValidity();
          populationTargetInput.addEventListener('input', function() { populationTargetInput.setCustomValidity(''); }, {once: true});
          return;
        }
        this.populationTarget = populationTarget;
        this.timeLimitEnabled = document.getElementById('goalTimeLimitEnabled').checked;
      } else {
        var timeLimitInput = document.getElementById('timeLimit');
        var timeLimitMinutes = Number(timeLimitInput.value);
        if (timeLimitInput.value.trim() === '' || !Number.isInteger(timeLimitMinutes) || timeLimitMinutes < 1 || timeLimitMinutes > 30) {
          timeLimitInput.setCustomValidity('Enter a whole number from 1 to 30.');
          timeLimitInput.reportValidity();
          timeLimitInput.addEventListener('input', function() { timeLimitInput.setCustomValidity(''); }, {once: true});
          return;
        }
        this.timeLimit = timeLimitMinutes * 60;
        this.timeLimitEnabled = true;
      }
    } else if (this.mode === 'versus' && (this.goal === 'town' || this.goal === 'city')) {
      this.timeLimitEnabled = document.getElementById('goalTimeLimitEnabled').checked;
    }
    if (this.timeLimitEnabled && this.goal !== 'population') {
      var goalTimeLimitInput = document.getElementById('goalTimeLimit');
      var goalTimeLimitMinutes = Number(goalTimeLimitInput.value);
      if (goalTimeLimitInput.value.trim() === '' || !Number.isInteger(goalTimeLimitMinutes) || goalTimeLimitMinutes < 1 || goalTimeLimitMinutes > 30) {
        goalTimeLimitInput.setCustomValidity('Enter a whole number from 1 to 30.');
        goalTimeLimitInput.reportValidity();
        goalTimeLimitInput.addEventListener('input', function() { goalTimeLimitInput.setCustomValidity(''); }, {once: true});
        return;
      }
      this.timeLimit = goalTimeLimitMinutes * 60;
    }
    this._createRoom();
  } else {
    this._joinRoom(document.getElementById('lobbyCode').value.trim().toUpperCase());
  }
};

MultiplayerLobby.prototype._status = function(message) {
  document.getElementById('lobbyStatus').textContent = message;
};

MultiplayerLobby.prototype._createRoom = function() {
  this.room = makeCode();
  this.isHost = true;
  this.players = [{id: this.playerId, name: this.name, color: colorForPlayer(0), population: 0, score: 0, cityClass: 'VILLAGE'}];
  this._openChannel();
  this._showLobby();
  this._status('Lobby created. Share code ' + this.room + ' with up to 19 friends online.');
};

MultiplayerLobby.prototype._joinRoom = function(code) {
  if (!/^[A-Z0-9]{4,6}$/.test(code)) return this._status('Invalid link. Enter a valid lobby code.');
  this.room = code;
  this.isHost = false;
  this._joinConfirmed = false;
  this.players = [];
  this._openChannel();
  if (!this.channel) return this._status('Invalid link. This lobby could not be reached.');
  this._send({type: 'join', id: this.playerId, name: this.name});
  this._status('Checking lobby link…');
  var self = this;
  if (this._joinTimeout) window.clearTimeout(this._joinTimeout);
  this._joinTimeout = window.setTimeout(function() {
    if (self._joinConfirmed) return;
    self.leave(false);
    self._status('Invalid link. No active lobby was found for that code.');
  }, 2500);
};

MultiplayerLobby.prototype._openChannel = function() {
  try { this.channel = createChannel(ROOM_PREFIX + this.room); }
  catch (e) { this._status('This browser does not support multiplayer rooms.'); return; }
  this.channel.onmessage = this._onMessage.bind(this);
  this._heartbeatTimer = window.setInterval(this._heartbeat.bind(this), 1000);
};

MultiplayerLobby.prototype._heartbeat = function() {
  if (this.channel) this._send({type: 'heartbeat', id: this.playerId, name: this.name, at: Date.now()});
};

MultiplayerLobby.prototype._send = function(message) {
  if (!this.channel) return;
  message.room = this.room;
  message.sender = this.playerId;
  this.channel.postMessage(message);
};

MultiplayerLobby.prototype._onMessage = function(event) {
  var message = event.data || {};
  if (message.sender === this.playerId) return;

  if (message.type === 'join' && this.isHost) {
    if (this.started && this.mode === 'versus')
      return this._send({type: 'join-rejected', target: message.id, reason: 'This Competitive game has already started.'});
    var taken = this.players.some(function(player) { return player.name.toLocaleLowerCase() === String(message.name).trim().toLocaleLowerCase(); });
    if (taken) return this._send({type: 'join-rejected', target: message.id, reason: 'That player name is already in use.'});
    if (this.players.length >= MAX_PLAYERS) return this._send({type: 'join-rejected', target: message.id, reason: 'This lobby is full (maximum 20 players).'});
    this.players.push({id: message.id, name: String(message.name).slice(0, 15), color: colorForPlayer(this.players.length), population: 0, score: 0, cityClass: 'VILLAGE'});
    this._broadcastRoster();
    this._renderPlayers();
    this._fillDisasterTargets();
    if (this.started && this.mode === 'cooperate' && this.game) {
      var snapshot = {isSavedGame: true, name: this.game.name, everClicked: this.game.everClicked};
      this.game.simulation.save(snapshot);
      this._send({type: 'game-start', target: message.id, mode: 'cooperate', goal: this.goal, timeLimit: this.timeLimit, cityName: this.game.name, map: snapshot});
    }
    return;
  }

  if (message.type === 'join-rejected' && message.target === this.playerId) {
    if (this._joinTimeout) window.clearTimeout(this._joinTimeout);
    this._joinTimeout = null;
    this._status(message.reason);
    this.leave(false);
    this._status(message.reason);
    return;
  }

  if (message.type === 'shared-disaster' && this.mode === 'cooperate') {
    if (this.game && typeof message.disaster === 'string') {
      this._applyDisaster(message.disaster, true, message.playerName, message.position);
    }
    return;
  }

  if (message.type === 'shared-disaster-request' && this.mode === 'cooperate' && this.isHost) {
    if (typeof message.disaster === 'string') {
      var requestingPlayer = this.players.find(function(player) { return player.id === message.id; });
      var requestingName = requestingPlayer ? requestingPlayer.name : 'A player';
      var position = this._applyDisaster(message.disaster, false, requestingName);
      this._sendSharedState();
      this._send({type: 'shared-disaster', disaster: message.disaster, playerName: requestingName, position: position});
    }
    return;
  }

  if (message.type === 'city-name' && this.mode === 'cooperate' && !this.isHost) {
    if (this.game && typeof message.name === 'string') {
      this.game.name = message.name.slice(0, 24);
      var sharedNameElement = document.getElementById('name');
      if (sharedNameElement) sharedNameElement.textContent = this.game.name;
    }
    return;
  }

  if (message.type === 'player-name') {
    var renamedPlayer = this.players.find(function(player) { return player.id === message.id; });
    if (renamedPlayer) {
      renamedPlayer.name = String(message.name || '').slice(0, 15);
      this._renderPlayers();
      this._renderStandings();
      this._fillDisasterTargets();
      var remoteCursor = this.cursorNodes[message.id];
      if (remoteCursor) {
        var cursorName = remoteCursor.querySelector('.remoteCursorName');
        if (cursorName) cursorName.textContent = renamedPlayer.name;
      }
    }
    if (this.isHost) this._broadcastRoster();
    return;
  }

  if (message.type === 'roster') {
    this.players = message.players || [];
    this.mode = message.mode || this.mode;
    this.goal = message.goal || this.goal;
    if (!this.isHost && !this._joinConfirmed) {
      this._joinConfirmed = true;
      if (this._joinTimeout) window.clearTimeout(this._joinTimeout);
      this._joinTimeout = null;
      this._showLobby();
    }
    this._renderPlayers();
    this._fillDisasterTargets();
    if (!this.started) this._status('Connected. Waiting for the host to start.');
    return;
  }

  if (message.type === 'player-left') {
    var leavingPlayer = this.players.find(function(player) { return player.id === message.id; });
    this.players = this.players.filter(function(player) { return player.id !== message.id; });
    delete this.spectators[message.id];
    this._renderPlayers();
    this._renderStandings();
    this._refreshSpectateOptions();
    this._fillDisasterTargets();
    if (this.spectatingPlayerId === message.id) this._returnToOwnCity();
    var wasHost = this.isHost;
    if (this.mode === 'versus' && !this.isHost && this.players.length && this.players[0].id === this.playerId) this.isHost = true;
    if (!wasHost && this.isHost && !this.eliminated) this._applyPermissions();
    if (this.isHost) this._broadcastRoster();
    if (this.started && this.mode === 'versus' && !this.roundEnded) {
      var remainingPlayers = this.players.filter(function(player) { return !player.finished && !player.eliminated; });
      if (remainingPlayers.length <= 1 && this.isHost) this._announceWinner(remainingPlayers.length ? remainingPlayers[0].name : 'No winner', 'forfeit', leavingPlayer ? leavingPlayer.name : 'Opponent');
    } else if (this.started && this.mode === 'cooperate') {
      this._notify((leavingPlayer ? leavingPlayer.name : 'A player') + ' left the shared city.');
    }
    return;
  }

  if (message.type === 'game-start' && (!message.target || message.target === this.playerId)) {
    this.mode = message.mode;
    this.goal = message.goal;
    this.timeLimit = message.timeLimit;
    this.timeLimitEnabled = !!message.timeLimitEnabled;
    this.populationTarget = Number(message.populationTarget) || 10000;
    this._launch(message.map, message.cityName, message.startedAt);
    return;
  }

  if (message.type === 'cursor' && (this.mode === 'cooperate' || (this.mode === 'versus' && message.id === this.spectatingPlayerId))) {
    this._renderCursor(message);
    return;
  }
  if (message.type === 'player-finished' && this.mode === 'versus') {
    var finishedPlayer = this.players.find(function(player) { return player.id === message.id; });
    if (finishedPlayer) Object.assign(finishedPlayer, message.stats || {}, {finished: true, eliminated: false});
    this._renderPlayers();
    this._renderStandings();
    this._refreshSpectateOptions();
    if (message.id === this.playerId) this._markFinished();
    else this._notify((finishedPlayer ? finishedPlayer.name : 'A player') + ' reached the goal and finished.');
    return;
  }
  if (message.type === 'player-eliminated' && this.mode === 'versus') {
    var eliminatedPlayer = this.players.find(function(player) { return player.id === message.id; });
    if (eliminatedPlayer) Object.assign(eliminatedPlayer, message.stats || {}, {eliminated: true, finished: false});
    delete this.spectators[message.id];
    this._renderPlayers();
    this._renderStandings();
    this._refreshSpectateOptions();
    if (this.spectatingPlayerId === message.id) this._returnToOwnCity();
    if (message.id === this.playerId) this._markEliminated(message.name || this.name);
    else this._notify((message.name || 'A player') + ' was eliminated.');
    return;
  }
  if (message.type === 'spectate-request' && message.targetPlayer === this.playerId && this.mode === 'versus' && this.game) {
    this.spectators[message.requester] = true;
    this._sendSpectateSnapshot(message.requester);
    return;
  }
  if (message.type === 'spectate-stop' && message.targetPlayer === this.playerId) {
    delete this.spectators[message.requester];
    return;
  }
  if (message.type === 'spectate-state' && message.target === this.playerId && message.playerId === this.spectatingPlayerId) {
    this._applySpectateSnapshot(message.state);
    return;
  }
  if (message.type === 'action' && this.mode === 'cooperate') { this._applyAction(message); return; }
  if (message.type === 'shared-state' && this.mode === 'cooperate' && !this.isHost) { this._applySharedState(message); return; }
  if (message.type === 'shared-notification' && this.mode === 'cooperate' && !this.isHost) {
    if (this.game && message.message && typeof message.message.subject === 'string') this.game.processFrontEndMessage(message.message, true);
    return;
  }

  if (message.type === 'progress') {
    var player = this.players.find(function(entry) { return entry.id === message.id; });
    if (player) Object.assign(player, message.progress);
    this._renderStandings();
    this._checkGoal(message);
    return;
  }

  if (message.type === 'disaster' && message.target === this.playerId && this.mode === 'versus' && message.sender !== this.playerId) this._applyDisaster(message.disaster, false);
  if (message.type === 'competitive-complete' && this.mode === 'versus') {
    this.players = message.players || this.players;
    this._renderStandings();
    this._endRound(message.name, message.reason || 'last-player', message.loser || '');
    return;
  }
  if (message.type === 'winner') this._endRound(message.name, message.reason, message.loser);
};
MultiplayerLobby.prototype._broadcastRoster = function() {
  this._send({type: 'roster', players: this.players, mode: this.mode, goal: this.goal});
};

MultiplayerLobby.prototype._showLobby = function() {
  document.getElementById('multiplayerMenu').classList.add('hidden');
  document.getElementById('invitePanel').classList.add('hidden');
  document.getElementById('lobbyPanel').classList.remove('hidden');
  document.getElementById('lobbyCodeDisplay').textContent = 'Room code: ' + this.room;
  document.getElementById('startLobbyGame').classList.toggle('hidden', !this.isHost);
  this._renderPlayers();
};

MultiplayerLobby.prototype._renderPlayers = function() {
  var list = document.getElementById('lobbyPlayers');
  if (!list) return;
  list.innerHTML = this.players.map(function(player) {
    return '<li><span class="playerSwatch" style="background:' + safeText(player.color) + '"></span>' + safeText(player.name) + (player.id === this.playerId ? ' (you)' : '') + '</li>';
  }, this).join('');
};

MultiplayerLobby.prototype.start = function() {
  if (!this.isHost || this.started) return;
  this.started = true;
  this.roundEnded = false;
  this.eliminated = false;
  var saveData = {};
  this.startMap.save(saveData);
  this.matchStartedAt = Date.now();
  this._send({type: 'game-start', mode: this.mode, goal: this.goal, timeLimit: this.timeLimit, timeLimitEnabled: this.timeLimitEnabled, populationTarget: this.populationTarget, startedAt: this.matchStartedAt, cityName: 'Shared City', map: saveData});
  this._launch(saveData, 'Shared City', this.matchStartedAt);
};

MultiplayerLobby.prototype._launch = function(mapData, cityName, startedAt) {
  this.started = true;
  this.roundEnded = false;
  this.eliminated = false;
  this.finished = false;
  this.matchStartedAt = Number(startedAt) || Date.now();
  this.spectatingPlayerId = null;
  this.ownSpectateSnapshot = null;
  this.spectators = Object.create(null);
  var oldSpectateControls = document.getElementById('spectateControls');
  if (oldSpectateControls) oldSpectateControls.classList.add('hidden');
  var oldResult = document.getElementById('multiplayerResult');
  if (oldResult) oldResult.classList.add('hidden');
  var returnButton = document.getElementById('returnToOwnCityButton');
  if (returnButton) returnButton.classList.add('hidden');
  document.getElementById('lobbyPanel').classList.add('hidden');
  document.getElementById('multiplayerMenu').classList.add('hidden');
  var splash = document.getElementById('splash');
  var start = document.getElementById('start');
  if (splash) splash.style.display = 'none';
  if (start) start.style.display = 'none';
  var map = this.startMap;
  if (!this.isHost && mapData && map) {
    if (mapData.isSavedGame) map = mapData;
    else map.load(mapData);
  }
  this.game = this.startGame(map, cityName || 'MyTown', this);
  this.game.multiplayerLobby = this;
  this.currentCityGame = true;
  this._setCityControlsLocked(false);
  this._attachGame(this.game);
  this._placeInviteButton();
  var inviteButton = document.getElementById('invitePlayersButton');
  if (inviteButton) inviteButton.classList.toggle('hidden', this.mode !== 'cooperate' || !this.isHost);
  this._status(this.mode === 'cooperate' ? 'Co-op city: shared map, player cursors, and building actions are synchronized between lobby members.' : 'Competitive game: progress updates are shared with the lobby.');
};

MultiplayerLobby.prototype.setMap = function(map) { this.startMap = map; };

MultiplayerLobby.prototype._applyPermissions = function() {
  var active = !!(this.started && this.channel);
  var guest = active && !this.isHost;
  var cooperative = active && this.mode === 'cooperate';
  var restrictGuestControls = guest && !cooperative;
  var budget = document.getElementById('budgetRequest');
  var settings = document.getElementById('settingsRequest');
  var pause = document.getElementById('pauseRequest');
  var disaster = document.getElementById('disasterRequest');
  if (budget) {
    budget.disabled = restrictGuestControls;
    budget.removeAttribute('aria-disabled');
    budget.title = restrictGuestControls ? 'Only the host can edit the budget.' : '';
  }
  if (settings) {
    settings.disabled = restrictGuestControls;
    settings.removeAttribute('aria-disabled');
    settings.title = restrictGuestControls ? 'Only the host can change settings.' : '';
  }
  if (pause) {
    pause.disabled = guest;
    pause.title = guest ? 'Only the host can pause the game.' : '';
  }
  if (disaster) {
    var blocked = active && this.mode === 'versus';
    disaster.disabled = blocked;
    disaster.title = blocked ? 'In Competitive, disasters must target an opponent.' : '';
  }
};

MultiplayerLobby.prototype._placeInviteButton = function() {
  var button = document.getElementById('invitePlayersButton');
  var panel = document.getElementById('miscButtons');
  var controls = document.querySelector('#miscButtons .inner');
  if (!button || !panel || !controls) return;
  panel.classList.remove('initialHidden');
  panel.classList.remove('hidden');
  var wrapper = document.getElementById('invitePlayersControl');
  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.id = 'invitePlayersControl';
    wrapper.className = 'multiplayerInviteControl';
    controls.appendChild(wrapper);
  }
  button.className = 'miscButton';
  button.removeAttribute('style');
  button.style.width = '100%';
  button.style.margin = '5px 0';
  button.style.background = '#245f86';
  button.style.color = '#fff';
  wrapper.appendChild(button);
};

MultiplayerLobby.prototype._setCityControlsLocked = function(locked) {
  document.querySelectorAll('.toolButton, #budgetRequest, #settingsRequest, #disasterRequest, #pauseRequest, #debugRequest, #saveRequest').forEach(function(control) {
    control.disabled = !!locked;
    control.style.pointerEvents = locked ? 'none' : '';
  });
};

MultiplayerLobby.prototype.setGame = function(game) {
  this.game = game;
  game.multiplayerLobby = this;
  this.startMap = game.gameMap;
  this.currentCityGame = true;
  this.mode = 'singleplayer';
  this._placeInviteButton();
  var button = document.getElementById('invitePlayersButton');
  if (button) button.classList.remove('hidden');
  this._applyPermissions();
  this._setCityControlsLocked(false);
};

MultiplayerLobby.prototype.inviteCurrentGame = function() {
  if (!this.game) return;
  if (this.isHost && this.started && this.mode === 'cooperate') {
    this._showInvitePanel();
    return;
  }
  this.name = this.name || this.game.name || 'Host';
  this.mode = 'cooperate';
  this.goal = 'town';
  this.isHost = true;
  this.started = true;
  this.roundEnded = false;
  this.room = makeCode();
  this.startMap = this.game.gameMap;
  this.players = [{id: this.playerId, name: this.name, color: colorForPlayer(0), population: 0, score: 0, cityClass: 'VILLAGE'}];
  this._openChannel();
  this._attachGame(this.game);
  this._applyPermissions();
  this._showInvitePanel();
  this._notify('Your city is ready for friends to join using the code ' + this.room + '.');
};

MultiplayerLobby.prototype._showInvitePanel = function() {
  document.getElementById('inviteCodeDisplay').textContent = this.room;
  document.getElementById('invitePanel').classList.remove('hidden');
};

MultiplayerLobby.prototype._copyInviteCode = function() {
  var code = this.room;
  if (!code) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(function() { this._notify('Invite code copied.'); }.bind(this)).catch(function() { this._notify('Your invite code is ' + code + '.'); }.bind(this));
  } else {
    this._notify('Your invite code is ' + code + '.');
  }
};

MultiplayerLobby.prototype._notify = function(message) {
  var notice = document.getElementById('multiplayerNotice');
  if (!notice) return;
  notice.textContent = message;
  notice.classList.remove('hidden');
  if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
  this.noticeTimer = window.setTimeout(function() { notice.classList.add('hidden'); }, 4200);
};

MultiplayerLobby.prototype._attachGame = function(game) {
  var self = this;
  this._placeInviteButton();
  var canvas = document.getElementById('MicropolisCanvas');
  if (canvas) {
    this.cursorLayer = document.createElement('div');
    this.cursorLayer.id = 'multiplayerCursorLayer';
    document.body.appendChild(this.cursorLayer);
    this._positionCursorLayer = function() {
      var rect = canvas.getBoundingClientRect();
      self.cursorLayer.style.left = rect.left + 'px';
      self.cursorLayer.style.top = rect.top + 'px';
      self.cursorLayer.style.width = rect.width + 'px';
      self.cursorLayer.style.height = rect.height + 'px';
    };
    this._positionCursorLayer();
    this._pointerMove = function(event) {
      if (!self.started || (self.mode !== 'cooperate' && (self.mode !== 'versus' || self.eliminated || self.spectatingPlayerId)) || Date.now() - self.lastPointerSent < 40) return;
      var rect = canvas.getBoundingClientRect();
      var gameCanvas = self.game && self.game.gameCanvas;
      if (!rect.width || !rect.height || !gameCanvas || !gameCanvas._tileSet) return;

      var origin = gameCanvas.getTileOrigin();
      var tileWidth = gameCanvas._tileSet.tileWidth;
      var canvasX = (event.clientX - rect.left) * (canvas.width / rect.width);
      var canvasY = (event.clientY - rect.top) * (canvas.height / rect.height);

      self.lastPointerSent = Date.now();
      self._send({
        type: 'cursor',
        id: self.playerId,
        name: self.name,
        color: self._myColor(),
        mapX: origin.x + canvasX / tileWidth,
        mapY: origin.y + canvasY / tileWidth,
        originX: origin.x,
        originY: origin.y
      });
    };
    canvas.addEventListener('pointermove', this._pointerMove);
    this.remoteCursorRefreshTimer = window.setInterval(function() {
      self._refreshRemoteCursors();
    }, 50);
    window.addEventListener('resize', this._positionCursorLayer);
    window.addEventListener('scroll', this._positionCursorLayer, true);
  }
  if (this.mode === 'cooperate') {
    game.inputStatus.addEventListener(Messages.TOOL_CLICKED, function(data) {
      var toolName = game.inputStatus.toolName;
      if (toolName === 'query' || game.inputStatus.currentTool === game.inputStatus.gameTools.query) return;
      var position = game.gameCanvas.canvasCoordinateToTileCoordinate(data.x, data.y);
      if (position) self._send({type: 'action', id: self.playerId, tool: toolName, x: position.x, y: position.y});
    });
    if (this.cursorLayer) this.cursorLayer.classList.add('cooperative');
  }
  document.getElementById('disasterSidebar').classList.toggle('hidden', this.mode !== 'versus');
  document.getElementById('competitiveStatus').classList.toggle('hidden', this.mode !== 'versus');
  this._fillDisasterTargets();
  this._applyPermissions();
  this._renderStandings();
  if (this.mode === 'versus' && (this.goal === 'population' || this.timeLimitEnabled)) this._startCountdown();
  this.progressTimer = window.setInterval(this._sendProgress.bind(this), 1000);
  if (this.mode === 'versus') {
    this.spectateStateTimer = window.setInterval(function() {
      if (self.roundEnded || !Object.keys(self.spectators).length) return;
      Object.keys(self.spectators).forEach(function(spectatorId) { self._sendSpectateSnapshot(spectatorId); });
    }, 2500);
  }
  if (this.mode === 'cooperate' && this.isHost) {
    this._sendSharedState();
    this.sharedStateTimer = window.setInterval(this._sendSharedState.bind(this), 1200);
  }
};

MultiplayerLobby.prototype.changePlayerName = function(name) {
  name = String(name || '').trim().slice(0, 15);
  if (!name || !this.started) return false;
  this.name = name;
  var own = this.players.find(function(player) { return player.id === this.playerId; }, this);
  if (own) own.name = name;
  this._send({type: 'player-name', id: this.playerId, name: name});
  this._renderPlayers();
  this._renderStandings();
  this._fillDisasterTargets();
  this._notify('Your player name is now ' + name + '.');
  return true;
};

MultiplayerLobby.prototype._myColor = function() {
  var player = this.players.find(function(entry) { return entry.id === this.playerId; }, this);
  return player ? player.color : colorForPlayer(0);
};

MultiplayerLobby.prototype._renderCursor = function(message) {
  if (!this.cursorLayer || !message || !Number.isFinite(message.mapX) || !Number.isFinite(message.mapY)) return;

  this.remoteCursorPositions[message.id] = message;

  var cursor = this.cursorNodes[message.id];
  if (!cursor) {
    cursor = document.createElement('div');
    cursor.className = 'remoteCursor';
    cursor.innerHTML = '<span class="remoteCursorName"></span><span class="remoteCursorArrow">➤</span>';
    this.cursorLayer.appendChild(cursor);
    this.cursorNodes[message.id] = cursor;
  }

  cursor.querySelector('.remoteCursorName').textContent = message.name;
  cursor.style.color = message.color;
  this._positionRemoteCursor(message.id);
};

MultiplayerLobby.prototype._positionRemoteCursor = function(playerId) {
  var canvas = document.getElementById('MicropolisCanvas');
  var gameCanvas = this.game && this.game.gameCanvas;
  var message = this.remoteCursorPositions[playerId];
  var cursor = this.cursorNodes[playerId];

  if (!canvas || !gameCanvas || !gameCanvas._tileSet || !message || !cursor) return;

  var origin = gameCanvas.getTileOrigin();
  var tileWidth = gameCanvas._tileSet.tileWidth;
  var rect = canvas.getBoundingClientRect();
  var scaleX = rect.width / canvas.width;
  var scaleY = rect.height / canvas.height;
  var x = (message.mapX - origin.x) * tileWidth * scaleX;
  var y = (message.mapY - origin.y) * tileWidth * scaleY;

  if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
    cursor.style.display = 'none';
    return;
  }

  cursor.style.left = x + 'px';
  cursor.style.top = y + 'px';
  cursor.style.display = 'block';
};

MultiplayerLobby.prototype._refreshRemoteCursors = function() {
  Object.keys(this.remoteCursorPositions).forEach(function(playerId) {
    this._positionRemoteCursor(playerId);
  }, this);
};

MultiplayerLobby.prototype._applyAction = function(message) {
  if (!this.game || message.id === this.playerId || message.tool === 'query') return;
  var tool = this.game.inputStatus.gameTools[message.tool];
  if (!tool || tool === this.game.inputStatus.gameTools.query || message.tool === 'query' || message.x < 0 || message.y < 0 || message.x >= this.game.gameMap.width || message.y >= this.game.gameMap.height) return;
  this.game._applyingRemoteMultiplayerAction = true;
  try {
    tool.doTool(message.x, message.y, this.game.simulation.blockMaps);
    tool.modifyIfEnoughFunding(this.game.simulation.budget);
  } finally {
    this.game._applyingRemoteMultiplayerAction = false;
  }
};

MultiplayerLobby.prototype.broadcastSharedMessage = function(message) {
  if (!this.isHost || !this.started || this.mode !== 'cooperate' || !message || typeof message.subject !== 'string') return;
  var sharedMessage = {subject: message.subject};
  if (message.data && typeof message.data === 'object') {
    var data = {};
    ['x', 'y'].forEach(function(key) {
      var value = message.data[key];
      if (typeof value === 'number' && Number.isFinite(value)) data[key] = value;
    });
    if (Object.keys(data).length) sharedMessage.data = data;
  }
  this._send({type: 'shared-notification', message: sharedMessage});
};

MultiplayerLobby.prototype._sendSharedState = function() {
  if (!this.isHost || !this.started || this.mode !== 'cooperate' || !this.game || !this.channel) return;
  var state = {name: this.game.name, defaultSpeed: this.game.defaultSpeed, disastersEnabled: this.game.simulation.disasterManager.disastersEnabled};
  this.game.simulation.save(state);
  state.cityPop = this.game.simulation.evaluation.cityPop;
  state.cityClass = this.game.simulation.evaluation.cityClass;
  state.cityScore = this.game.simulation.evaluation.cityScore;
  state.cityScoreDelta = this.game.simulation.evaluation.cityScoreDelta;
  this._send({type: 'shared-state', state: state, sentAt: Date.now()});
};

MultiplayerLobby.prototype._applySharedState = function(message) {
  if (!this.game || !message.state || message.state._cityTime === undefined) return;
  if (message.sentAt && message.sentAt <= (this.lastSharedStateAt || 0)) return;
  this.lastSharedStateAt = message.sentAt || Date.now();
  var state = message.state;
  try {
    this.game.simulation.load(state);
    var evaluation = this.game.simulation.evaluation;
    if (Number.isFinite(Number(state.cityPop))) evaluation.cityPop = Number(state.cityPop);
    if (Number.isFinite(Number(state.cityScore))) evaluation.cityScore = Number(state.cityScore);
    if (Number.isFinite(Number(state.cityScoreDelta))) evaluation.cityScoreDelta = Number(state.cityScoreDelta);
    if (state.cityClass) {
      evaluation.cityClass = state.cityClass;
      evaluation.cityClassLast = state.cityClass;
    }
    this.game.name = state.name || this.game.name;
    if (state.defaultSpeed !== undefined) {
      this.game.defaultSpeed = state.defaultSpeed;
      this.game.simulation.setSpeed(state.defaultSpeed);
    }
    if (state.disastersEnabled !== undefined) this.game.simulation.disasterManager.disastersEnabled = state.disastersEnabled;
    var budget = this.game.simulation.budget;
    var date = this.game.simulation.getDate();
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var setText = function(id, value) { var element = document.getElementById(id); if (element) element.textContent = value; };
    setText('population', Number(evaluation.cityPop || 0).toLocaleString());
    setText('score', Number(evaluation.cityScore || 0).toLocaleString());
    setText('funds', Number(budget.totalFunds || 0).toLocaleString());
    setText('cclass', evaluation.cityClass || 'VILLAGE');
    setText('date', (months[date.month] || '') + ' ' + date.year);
    setText('name', this.game.name);
  } catch (error) {
    console.warn('Could not apply shared city state:', error);
  }
};

MultiplayerLobby.prototype._sendProgress = function() {
  if (!this.game || !this.channel || this.roundEnded || this.eliminated || this.finished) return;
  var evaluation = this.game.simulation.evaluation;
  var funds = this.game.simulation.budget.totalFunds;
  var progress = {population: evaluation.cityPop || 0, score: evaluation.cityScore || 0, cityClass: evaluation.cityClass || 'VILLAGE', funds: funds, bankrupt: funds <= 0, elapsedSeconds: Math.max(0, Math.floor((Date.now() - this.matchStartedAt) / 1000))};
  var own = this.players.find(function(player) { return player.id === this.playerId; }, this);
  if (own) Object.assign(own, progress);
  this._send({type: 'progress', id: this.playerId, name: this.name, progress: progress});
  this._renderStandings();
  this._checkGoal({id: this.playerId, name: this.name, progress: progress});
};

MultiplayerLobby.prototype._renderStandings = function() {
  var target = document.getElementById('competitivePlayers');
  if (!target) return;
  target.innerHTML = this.players.map(function(player) {
    var population = Number(player.population || 0);
    var percent = this.goal === 'town' ? Math.min(100, population / GOAL_POPULATION.town * 100) : this.goal === 'city' ? Math.min(100, population / GOAL_POPULATION.city * 100) : this.goal === 'population-target' ? Math.min(100, population / Math.max(1, this.populationTarget || 10000) * 100) : Math.max(0, Math.min(100, population / 10000 * 100));
    var status = player.lastStanding ? ' — Last standing' : (player.finished ? ' — Finished' : (player.eliminated ? ' — Bankrupt' : ''));
    var stat = 'Population ' + population.toLocaleString() + status;
    return '<div class="standing"><div><strong>' + safeText(player.name) + '</strong> — ' + stat + '</div><div class="progressTrack"><span style="width:' + percent + '%;background:' + safeText(player.color) + '"></span></div></div>';
  }, this).join('');
};

MultiplayerLobby.prototype._checkGoal = function(message) {
  if (this.mode !== 'versus' || !message.progress || !this.isHost || this.roundEnded) return;
  var activePlayer = this.players.find(function(player) { return player.id === message.id; });
  if (!activePlayer || activePlayer.finished || activePlayer.eliminated) return;
  Object.assign(activePlayer, message.progress);
  if (message.progress.bankrupt) {
    var eliminatedName = message.name || activePlayer.name;
    activePlayer.eliminated = true;
    activePlayer.finished = false;
    activePlayer.status = 'Bankrupt';
    activePlayer.finishTime = null;
    this._send({type: 'player-eliminated', id: message.id, name: eliminatedName, stats: activePlayer});
    if (message.id === this.playerId) this._markEliminated(eliminatedName);
    else this._notify(eliminatedName + ' was eliminated.');
    this._broadcastRoster();
    this._renderPlayers();
    this._renderStandings();
    this._refreshSpectateOptions();
    this._fillDisasterTargets();
    this._checkLastStanding();
    return;
  }
  var won = this.goal === 'town' ? message.progress.population >= GOAL_POPULATION.town : this.goal === 'city' ? message.progress.population >= GOAL_POPULATION.city : this.goal === 'population-target' ? message.progress.population >= this.populationTarget : false;
  if (won) {
    activePlayer.finished = true;
    activePlayer.eliminated = false;
    activePlayer.status = 'Finished';
    activePlayer.finishTime = Number.isFinite(Number(message.progress.elapsedSeconds)) ? Number(message.progress.elapsedSeconds) : Math.max(0, Math.floor((Date.now() - this.matchStartedAt) / 1000));
    activePlayer.finishPopulation = Number(message.progress.population || 0);
    activePlayer.finishScore = Number(message.progress.score || 0);
    activePlayer.finishFunds = Number(message.progress.funds || 0);
    this._send({type: 'player-finished', id: message.id, stats: activePlayer});
    if (message.id === this.playerId) this._markFinished();
    else this._notify(activePlayer.name + ' reached the goal and finished.');
    this._broadcastRoster();
    this._renderPlayers();
    this._renderStandings();
    this._refreshSpectateOptions();
    this._checkLastStanding();
  }
};

MultiplayerLobby.prototype._checkLastStanding = function() {
  if (!this.isHost || this.roundEnded) return;
  var active = this.players.filter(function(player) { return !player.finished && !player.eliminated; });
  if (this.timeLimitEnabled && active.length > 0) return;
  if (this.timeLimitEnabled && active.length === 0) {
    this._announceWinner('', 'time-limit', '');
    return;
  }
  if (active.length <= 1) {
    if (active.length === 1) {
      active[0].lastStanding = true;
      active[0].status = 'Last place';
    }
    var finishers = this.players.filter(function(player) { return player.finished && Number.isFinite(Number(player.finishTime)); });
    finishers.sort(function(a, b) { return Number(a.finishTime) - Number(b.finishTime); });
    var winningTime = finishers.length ? Number(finishers[0].finishTime) : null;
    var winners = winningTime === null ? [] : finishers.filter(function(player) { return Number(player.finishTime) === winningTime; });
    var winnerName = winners.length === 1 ? winners[0].name : winners.length > 1 ? (winners.length > 2 ? 'Multiple people came first' : winners[0].name + ' and ' + winners[1].name) : 'No winner';
    this._announceWinner(winnerName, 'last-player', '');
  }
};

MultiplayerLobby.prototype._announceWinner = function(name, reason, loser) {
  if (this.roundEnded) return;
  var active = this.players.filter(function(player) { return !player.finished && !player.eliminated; });
  if (this.goal === 'population') {
    var highestPopulation = this.players.reduce(function(highest, player) {
      return Math.max(highest, Number(player.population || player.finishPopulation || 0));
    }, 0);
    var populationWinners = this.players.filter(function(player) {
      return Number(player.population || player.finishPopulation || 0) === highestPopulation;
    });
    this.players.forEach(function(player) {
      player.winner = populationWinners.indexOf(player) !== -1;
      player.lastStanding = false;
      if (player.winner) player.status = 'Winner';
    });
    name = populationWinners.length > 2 ? 'Multiple people came first' : populationWinners.map(function(player) { return player.name; }).join(' and ') || 'No winner';
  } else if (reason === 'last-player' || reason === 'forfeit' || reason === 'time-limit') {
    if (reason === 'time-limit') {
      this.players.forEach(function(player) {
        if (!player.finished) {
          player.didNotFinish = true;
          player.status = 'Did not finish';
        }
      });
    }
    if (reason !== 'time-limit' && active.length === 1) {
      active[0].lastStanding = true;
      active[0].status = 'Last place';
    }
    var finishers = this.players.filter(function(player) { return player.finished && Number.isFinite(Number(player.finishTime)); });
    finishers.sort(function(a, b) { return Number(a.finishTime) - Number(b.finishTime); });
    var firstTime = finishers.length ? Number(finishers[0].finishTime) : null;
    var winners = firstTime === null ? [] : finishers.filter(function(player) { return Number(player.finishTime) === firstTime; });
    this.players.forEach(function(player) {
      player.winner = winners.indexOf(player) !== -1;
      if (player.winner) player.status = 'Winner';
    });
    name = winners.length > 2 ? 'Multiple people came first' : winners.map(function(player) { return player.name; }).join(' and ') || 'No winner';
  } else {
    var matchWinner = this.players.find(function(player) { return player.name === name; });
    if (matchWinner) {
      matchWinner.winner = true;
      matchWinner.status = 'Winner';
    }
  }
  this._send({type: 'competitive-complete', name: name, reason: reason || 'last-player', loser: loser || '', players: this.players});
  this._endRound(name, reason || 'last-player', loser || '');
};

MultiplayerLobby.prototype._endRound = function(name, reason, loser) {
  if (this.roundEnded) return;
  this.roundEnded = true;
  if (this.game) {
    if (!this.ownSpectateSnapshot) this.ownSpectateSnapshot = this._createSpectateSnapshot();
    this.game.multiplayerReadOnly = true;
    this.game.isPaused = true;
    this._setCityControlsLocked(true);
    if (this.game.dialogOpen && this.game._openWindow && this.game[this.game._openWindow]) {
      try { this.game[this.game._openWindow].close(); } catch (error) {}
      this.game.dialogOpen = false;
      this.game._openWindow = null;
    }
    if (this.game.inputStatus) this.game.inputStatus.clearTool();
    var pauseButton = document.getElementById('pauseRequest');
    if (pauseButton) pauseButton.disabled = true;
  }
  if (this.countdown) window.clearInterval(this.countdown);
  if (this.progressTimer) window.clearInterval(this.progressTimer);
  if (this.sharedStateTimer) window.clearInterval(this.sharedStateTimer);
  if (this.spectateStateTimer) {
    Object.keys(this.spectators).forEach(function(spectatorId) { this._sendSpectateSnapshot(spectatorId); }, this);
    window.clearInterval(this.spectateStateTimer);
  }
  var sidebar = document.getElementById('disasterSidebar');
  if (sidebar) sidebar.classList.add('hidden');
  var result = document.getElementById('multiplayerResult');
  if (result) {
    var text = name && name !== 'No winner' ? name + ' won!' : 'The Competitive game has ended.';
    if (reason === 'bankruptcy' && loser) text = loser + ' went bankrupt. ' + text;
    else if (reason === 'forfeit' && loser) text = loser + ' left the Competitive game. ' + text;
    result.textContent = text;
    result.classList.remove('hidden');
  }
  this._showSpectateControls();
  this._showFinalLeaderboard(name);
  if (name === this.name && loser !== this.name) this._notify('You win! ' + (reason === 'forfeit' ? 'Your opponent left.' : ''));
  else if (loser === this.name) this._notify('You lost. ' + (reason === 'bankruptcy' ? 'Your city went bankrupt.' : ''));
  else this._notify((loser ? loser + ' lost. ' : '') + name + ' wins!');
};

MultiplayerLobby.prototype._showFinalLeaderboard = function(winnerName) {
  var panel = document.getElementById('competitiveLeaderboard');
  var rows = document.getElementById('competitiveLeaderboardRows');
  var winner = document.getElementById('competitiveLeaderboardWinner');
  if (!panel || !rows) return;
  var populationMode = this.goal === 'population';
  var timedRace = this.timeLimitEnabled && this.goal !== 'population';
  var ordered = this.players.slice().sort(function(a, b) {
    if (timedRace) {
      if (!!a.finished !== !!b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished) return Number(a.finishTime || 0) - Number(b.finishTime || 0);
      return Number(b.population || 0) - Number(a.population || 0);
    }
    if (populationMode) {
      return Number(b.population || b.finishPopulation || 0) - Number(a.population || a.finishPopulation || 0);
    }
    if (!!a.lastStanding !== !!b.lastStanding) return a.lastStanding ? 1 : -1;
    if (!!a.winner !== !!b.winner) return a.winner ? -1 : 1;
    if (a.finished && b.finished) return Number(a.finishTime || 0) - Number(b.finishTime || 0);
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.lastStanding) return 1;
    if (b.lastStanding) return -1;
    return Number(b.population || 0) - Number(a.population || 0);
  });
  var formatTime = function(seconds) {
    if (!Number.isFinite(Number(seconds))) return '—';
    var total = Math.max(0, Math.floor(Number(seconds)));
    var minutes = Math.floor(total / 60);
    var remainder = total % 60;
    return minutes + ':' + String(remainder).padStart(2, '0');
  };
  rows.innerHTML = ordered.map(function(player, index) {
    var time = populationMode ? '—' : (player.finished ? formatTime(player.finishTime) : '—');
    var population = Number(player.population || player.finishPopulation || 0).toLocaleString();
    var cityClass = safeText(player.cityClass || '—');
    var score = Number(player.score || player.finishScore || 0).toLocaleString();
    var funds = '$' + Number(player.funds || player.finishFunds || 0).toLocaleString();
    var result = timedRace && player.didNotFinish ? 'Did not finish' : (timedRace && player.finished ? 'Finished' : '');
    return '<tr><td>' + (index + 1) + '</td><td>' + safeText(player.name) + '</td><td>' + safeText(time) + '</td><td>' + population + '</td><td>' + cityClass + '</td><td>' + score + '</td><td>' + funds + '</td><td>' + safeText(result) + '</td></tr>';
  }).join('');
  if (winner) winner.textContent = winnerName && winnerName !== 'No winner' ? winnerName + ' won!' : 'The Competitive game has ended.';
  panel.classList.remove('hidden');
};
MultiplayerLobby.prototype._createSpectateSnapshot = function() {
  if (!this.game || !this.game.simulation) return null;
  var state = {name: this.game.name, everClicked: this.game.everClicked};
  this.game.simulation.save(state);
  state.cityPop = this.game.simulation.evaluation.cityPop;
  state.cityClass = this.game.simulation.evaluation.cityClass;
  state.cityScore = this.game.simulation.evaluation.cityScore;
  state.cityScoreDelta = this.game.simulation.evaluation.cityScoreDelta;
  state.defaultSpeed = this.game.defaultSpeed;
  state.disastersEnabled = this.game.simulation.disasterManager.disastersEnabled;
  state.cameraOrigin = this.game.gameCanvas ? this.game.gameCanvas.getTileOrigin() : null;
  return state;
};

MultiplayerLobby.prototype._sendSpectateSnapshot = function(target) {
  var state = this.spectatingPlayerId && this.ownSpectateSnapshot ? this.ownSpectateSnapshot : this._createSpectateSnapshot();
  if (state) this._send({type: 'spectate-state', target: target, playerId: this.playerId, state: state});
};

MultiplayerLobby.prototype._applySpectateSnapshot = function(state, restoreCamera) {
  if (!this.game || !state || state._cityTime === undefined) return;
  try {
    this.game.simulation.load(state);
    var evaluation = this.game.simulation.evaluation;
    if (Number.isFinite(Number(state.cityPop))) evaluation.cityPop = Number(state.cityPop);
    if (Number.isFinite(Number(state.cityScore))) evaluation.cityScore = Number(state.cityScore);
    if (Number.isFinite(Number(state.cityScoreDelta))) evaluation.cityScoreDelta = Number(state.cityScoreDelta);
    if (state.cityClass) {
      evaluation.cityClass = state.cityClass;
      evaluation.cityClassLast = state.cityClass;
    }
    this.game.name = state.name || this.game.name;
    if (this.game.gameCanvas) {
      if (restoreCamera && state.cameraOrigin && Number.isFinite(state.cameraOrigin.x) && Number.isFinite(state.cameraOrigin.y)) {
        try { this.game.gameCanvas.moveTo(state.cameraOrigin.x, state.cameraOrigin.y); } catch (error) {}
      }
      this.game.gameCanvas._lastPaintedTiles = null;
      this.game.gameCanvas._pendingDimensionChange = true;
    }
    var budget = this.game.simulation.budget;
    var date = this.game.simulation.getDate();
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var setText = function(id, value) { var element = document.getElementById(id); if (element) element.textContent = value; };
    setText('population', Number(evaluation.cityPop || 0).toLocaleString());
    setText('score', Number(evaluation.cityScore || 0).toLocaleString());
    setText('funds', Number(budget.totalFunds || 0).toLocaleString());
    setText('cclass', evaluation.cityClass || 'VILLAGE');
    setText('date', (months[date.month] || '') + ' ' + date.year);
    setText('name', this.game.name);
  } catch (error) {
    console.warn('Could not apply spectated city:', error);
  }
};

MultiplayerLobby.prototype._refreshSpectateOptions = function() {
  var select = document.getElementById('spectatePlayerSelect');
  if (!select) return;
  var previous = select.value;
  select.innerHTML = '';
  this.players.filter(function(player) { return player.id !== this.playerId && !player.finished && !player.eliminated; }, this).forEach(function(player) {
    var option = document.createElement('option');
    option.value = player.id;
    option.textContent = player.name;
    select.appendChild(option);
  }, this);
  if (this.players.some(function(player) { return player.id === previous; })) select.value = previous;
  var button = document.getElementById('spectatePlayerButton');
  if (button) button.disabled = select.options.length === 0;
};

MultiplayerLobby.prototype._showSpectateControls = function() {
  if (this.mode !== 'versus' || (!this.roundEnded && !this.eliminated && !this.finished)) return;
  var controls = document.getElementById('spectateControls');
  if (controls) controls.classList.remove('hidden');
  this._refreshSpectateOptions();
};

MultiplayerLobby.prototype._markFinished = function() {
  if (this.finished || this.roundEnded) return;
  this.finished = true;
  if (this.game) {
    this.ownSpectateSnapshot = this._createSpectateSnapshot();
    this.game.multiplayerReadOnly = true;
    this.game.isPaused = true;
    this._setCityControlsLocked(true);
    if (this.game.dialogOpen && this.game._openWindow && this.game[this.game._openWindow]) {
      try { this.game[this.game._openWindow].close(); } catch (error) {}
      this.game.dialogOpen = false;
      this.game._openWindow = null;
    }
    if (this.game.inputStatus) this.game.inputStatus.clearTool();
    var pauseButton = document.getElementById('pauseRequest');
    if (pauseButton) pauseButton.disabled = true;
  }
  var disasterSidebar = document.getElementById('disasterSidebar');
  if (disasterSidebar) disasterSidebar.classList.add('hidden');
  this._showSpectateControls();
  this._notify('You reached the goal! Your city is now locked. You can spectate players still competing.');
};

MultiplayerLobby.prototype._markEliminated = function(playerName) {
  if (this.eliminated) return;
  this.eliminated = true;
  if (this.game) {
    this.ownSpectateSnapshot = this._createSpectateSnapshot();
    this.game.multiplayerReadOnly = true;
    this.game.isPaused = true;
    this._setCityControlsLocked(true);
    if (this.game.dialogOpen && this.game._openWindow && this.game[this.game._openWindow]) {
      try { this.game[this.game._openWindow].close(); } catch (error) {}
      this.game.dialogOpen = false;
      this.game._openWindow = null;
    }
    if (this.game.inputStatus) this.game.inputStatus.clearTool();
    var pauseButton = document.getElementById('pauseRequest');
    if (pauseButton) pauseButton.disabled = true;
  }
  if (this.progressTimer) window.clearInterval(this.progressTimer);
  var disasterSidebar = document.getElementById('disasterSidebar');
  if (disasterSidebar) disasterSidebar.classList.add('hidden');
  if (this.spectateStateTimer) Object.keys(this.spectators).forEach(function(spectatorId) { this._sendSpectateSnapshot(spectatorId); }, this);
  this._showSpectateControls();
  this._notify((playerName || this.name) + ' has been eliminated. You can spectate the remaining players.');
};

MultiplayerLobby.prototype._startSpectating = function() {
  if ((!this.roundEnded && !this.eliminated && !this.finished) || !this.game) return;
  var select = document.getElementById('spectatePlayerSelect');
  var target = select && select.value;
  if (!target || !this.players.some(function(player) { return player.id === target && !player.finished && !player.eliminated; })) {
    this._notify('Choose a player who is still in the game.');
    return;
  }
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  if (!this.ownSpectateSnapshot) this.ownSpectateSnapshot = this._createSpectateSnapshot();
  this.spectatingPlayerId = target;
  Object.keys(this.cursorNodes).forEach(function(id) {
    var node = this.cursorNodes[id];
    if (node && node.parentNode) node.parentNode.removeChild(node);
    delete this.cursorNodes[id];
    delete this.remoteCursorPositions[id];
  }, this);
  var player = this.players.find(function(entry) { return entry.id === target; });
  var returnButton = document.getElementById('returnToOwnCityButton');
  if (returnButton) returnButton.classList.remove('hidden');
  this._send({type: 'spectate-request', targetPlayer: target, requester: this.playerId});
  this._notify('Requesting ' + (player ? player.name : 'player') + "'s city…");
};

MultiplayerLobby.prototype._returnToOwnCity = function() {
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  this.spectatingPlayerId = null;
  if (this.ownSpectateSnapshot) this._applySpectateSnapshot(this.ownSpectateSnapshot, true);
  var returnButton = document.getElementById('returnToOwnCityButton');
  if (returnButton) returnButton.classList.add('hidden');
  Object.keys(this.cursorNodes).forEach(function(id) {
    var node = this.cursorNodes[id];
    if (node && node.parentNode) node.parentNode.removeChild(node);
    delete this.cursorNodes[id];
    delete this.remoteCursorPositions[id];
  }, this);
  this._notify('Returned to your own city. Your city is locked because the game has ended.');
};

MultiplayerLobby.prototype._startCountdown = function() {
  if (this.countdown) window.clearInterval(this.countdown);
  var self = this;
  var output = document.getElementById('competitiveTimer');
  var deadline = this.matchStartedAt + this.timeLimit * 1000;
  var update = function() {
    var remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    var minutes = Math.floor(remaining / 60);
    var seconds = remaining % 60;
    if (output) output.textContent = 'Time left: ' + minutes + ':' + String(seconds).padStart(2, '0');
    if (remaining <= 0) {
      window.clearInterval(self.countdown);
      if (self.isHost && !self.roundEnded) {
        if (self.goal === 'population') {
          var winner = self.players.slice().sort(function(a, b) {
            var aValue = Number(a.population || 0);
            var bValue = Number(b.population || 0);
            return bValue - aValue;
          })[0];
          if (winner) self._announceWinner(winner.name);
        } else {
          self._announceWinner('', 'time-limit', '');
        }
      }
    }
  };
  update();
  this.countdown = window.setInterval(update, 250);
};
MultiplayerLobby.prototype._fillDisasterTargets = function() {
  var select = document.getElementById('disasterTarget');
  if (!select) return;
  select.innerHTML = '';
  this.players.filter(function(player) { return player.id !== this.playerId && !player.finished && !player.eliminated; }, this).forEach(function(player) {
    var option = document.createElement('option');
    option.value = player.id;
    option.textContent = player.name;
    select.appendChild(option);
  });
};

MultiplayerLobby.prototype._sendDisaster = function(disaster) {
  if (!this.game || this.mode !== 'versus' || this.roundEnded || this.eliminated) return;
  var target = document.getElementById('disasterTarget').value;
  var opponent = this.players.find(function(player) { return player.id === target && player.id !== this.playerId && !player.finished && !player.eliminated; }, this);
  if (!target || !opponent) return this._notify('Choose an opponent. You cannot target your own city.');
  var budget = this.game.simulation.budget;
  if (budget.totalFunds < 10000) {
    return this._notify('Not enough money for ' + disaster + '. It costs $10,000; you only have $' + budget.totalFunds.toLocaleString() + '.');
  }
  budget.spend(10000);
  this._send({type: 'disaster', target: target, disaster: disaster});
  this._notify(disaster + ' sent for $10,000.');
};
MultiplayerLobby.prototype.requestSharedDisaster = function(disaster) {
  if (!this.started || this.mode !== 'cooperate' || !this.game) return false;
  var allowed = ['Monster', 'Fire', 'Flood', 'Crash', 'Meltdown', 'Tornado'];
  if (allowed.indexOf(disaster) === -1) return false;
  if (this.isHost) {
    var position = this._applyDisaster(disaster, false, this.name);
    this._sendSharedState();
    this._send({type: 'shared-disaster', disaster: disaster, playerName: this.name, position: position});
  } else {
    this._send({type: 'shared-disaster-request', id: this.playerId, disaster: disaster});
  }
  return true;
};

MultiplayerLobby.prototype._applyDisaster = function(disaster, remote, playerName, position) {
  if (!this.game) return null;
  var simulation = this.game.simulation;
  var spriteManager = simulation.spriteManager;
  var previousSharedDisaster = this.game._applyingSharedDisaster;
  this.game._applyingSharedDisaster = !!remote;
  try {
    switch (disaster) {
      case 'Monster':
        if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) spriteManager.makeMonsterAt(position.x, position.y);
        else spriteManager.makeMonster();
        break;
      case 'Fire': simulation.disasterManager.makeFire(); break;
      case 'Flood': simulation.disasterManager.makeFlood(); break;
      case 'Crash': simulation.disasterManager.makeCrash(); break;
      case 'Meltdown': simulation.disasterManager.makeMeltdown(); break;
      case 'Tornado':
        spriteManager.makeTornado(position && position.x, position && position.y, !!remote);
        break;
      default: return null;
    }
  } finally {
    this.game._applyingSharedDisaster = previousSharedDisaster;
  }
  var spriteType = disaster === 'Tornado' ? 6 : (disaster === 'Monster' ? 5 : null);
  var sprite = spriteType === null ? null : spriteManager.getSprite(spriteType);
  var result = sprite ? {x: sprite.worldX, y: sprite.worldY} : null;
  var actor = String(playerName || this.name || 'A player').slice(0, 15);
  this._notify(actor + ' started a ' + disaster + ' disaster.');
  return result;
};

MultiplayerLobby.prototype.leave = function(announce) {
  announce = announce !== false;
  if (this._joinTimeout) window.clearTimeout(this._joinTimeout);
  this._joinTimeout = null;
  if (announce && this.channel) this._send({type: 'player-left', id: this.playerId});
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  if (this.spectateStateTimer) window.clearInterval(this.spectateStateTimer);
  if (this.channel) this.channel.close();
  this.channel = null;
  if (this._heartbeatTimer) window.clearInterval(this._heartbeatTimer);
  if (this.progressTimer) window.clearInterval(this.progressTimer);
  if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
  if (this.remoteCursorRefreshTimer) window.clearInterval(this.remoteCursorRefreshTimer);
  if (this.countdown) window.clearInterval(this.countdown);
  if (this._pointerMove) {
    var canvas = document.getElementById('MicropolisCanvas');
    if (canvas) canvas.removeEventListener('pointermove', this._pointerMove);
  }
  if (this._positionCursorLayer) {
    window.removeEventListener('resize', this._positionCursorLayer);
    window.removeEventListener('scroll', this._positionCursorLayer, true);
  }
  if (this.cursorLayer && this.cursorLayer.parentNode) this.cursorLayer.parentNode.removeChild(this.cursorLayer);
  document.getElementById('lobbyPanel').classList.add('hidden');
  document.getElementById('competitiveStatus').classList.add('hidden');
  document.getElementById('disasterSidebar').classList.add('hidden');
  document.getElementById('spectateControls').classList.add('hidden');
  document.getElementById('multiplayerMenu').classList.remove('hidden');
  this.started = false;
};

export { MultiplayerLobby }; + Number(player.funds || player.finishFunds || 0).toLocaleString();
    var result = timedRace && player.didNotFinish ? 'Did not finish' : (timedRace && player.finished ? 'Finished' : '');
    return '<tr><td>' + (index + 1) + '</td><td>' + safeText(player.name) + '</td><td>' + safeText(time) + '</td><td>' + population + '</td><td>' + cityClass + '</td><td>' + score + '</td><td>' + funds + '</td><td>' + safeText(result) + '</td></tr>';
  }).join('');
  if (winner) winner.textContent = winnerName && winnerName !== 'No winner' ? winnerName + ' won!' : 'The Competitive game has ended.';
  panel.classList.remove('hidden');
};

MultiplayerLobby.prototype._createSpectateSnapshot = function() {
  if (!this.game || !this.game.simulation) return null;
  var state = {name: this.game.name, everClicked: this.game.everClicked};
  this.game.simulation.save(state);
  state.cityPop = this.game.simulation.evaluation.cityPop;
  state.cityClass = this.game.simulation.evaluation.cityClass;
  state.cityScore = this.game.simulation.evaluation.cityScore;
  state.cityScoreDelta = this.game.simulation.evaluation.cityScoreDelta;
  state.defaultSpeed = this.game.defaultSpeed;
  state.disastersEnabled = this.game.simulation.disasterManager.disastersEnabled;
  state.cameraOrigin = this.game.gameCanvas ? this.game.gameCanvas.getTileOrigin() : null;
  return state;
};

MultiplayerLobby.prototype._sendSpectateSnapshot = function(target) {
  var state = this.spectatingPlayerId && this.ownSpectateSnapshot ? this.ownSpectateSnapshot : this._createSpectateSnapshot();
  if (state) this._send({type: 'spectate-state', target: target, playerId: this.playerId, state: state});
};

MultiplayerLobby.prototype._applySpectateSnapshot = function(state, restoreCamera) {
  if (!this.game || !state || state._cityTime === undefined) return;
  try {
    this.game.simulation.load(state);
    var evaluation = this.game.simulation.evaluation;
    if (Number.isFinite(Number(state.cityPop))) evaluation.cityPop = Number(state.cityPop);
    if (Number.isFinite(Number(state.cityScore))) evaluation.cityScore = Number(state.cityScore);
    if (Number.isFinite(Number(state.cityScoreDelta))) evaluation.cityScoreDelta = Number(state.cityScoreDelta);
    if (state.cityClass) {
      evaluation.cityClass = state.cityClass;
      evaluation.cityClassLast = state.cityClass;
    }
    this.game.name = state.name || this.game.name;
    if (this.game.gameCanvas) {
      if (restoreCamera && state.cameraOrigin && Number.isFinite(state.cameraOrigin.x) && Number.isFinite(state.cameraOrigin.y)) {
        try { this.game.gameCanvas.moveTo(state.cameraOrigin.x, state.cameraOrigin.y); } catch (error) {}
      }
      this.game.gameCanvas._lastPaintedTiles = null;
      this.game.gameCanvas._pendingDimensionChange = true;
    }
    var budget = this.game.simulation.budget;
    var date = this.game.simulation.getDate();
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var setText = function(id, value) { var element = document.getElementById(id); if (element) element.textContent = value; };
    setText('population', Number(evaluation.cityPop || 0).toLocaleString());
    setText('score', Number(evaluation.cityScore || 0).toLocaleString());
    setText('funds', Number(budget.totalFunds || 0).toLocaleString());
    setText('cclass', evaluation.cityClass || 'VILLAGE');
    setText('date', (months[date.month] || '') + ' ' + date.year);
    setText('name', this.game.name);
  } catch (error) {
    console.warn('Could not apply spectated city:', error);
  }
};

MultiplayerLobby.prototype._refreshSpectateOptions = function() {
  var select = document.getElementById('spectatePlayerSelect');
  if (!select) return;
  var previous = select.value;
  select.innerHTML = '';
  this.players.filter(function(player) { return player.id !== this.playerId && !player.finished && !player.eliminated; }, this).forEach(function(player) {
    var option = document.createElement('option');
    option.value = player.id;
    option.textContent = player.name;
    select.appendChild(option);
  }, this);
  if (this.players.some(function(player) { return player.id === previous; })) select.value = previous;
  var button = document.getElementById('spectatePlayerButton');
  if (button) button.disabled = select.options.length === 0;
};

MultiplayerLobby.prototype._showSpectateControls = function() {
  if (this.mode !== 'versus' || (!this.roundEnded && !this.eliminated && !this.finished)) return;
  var controls = document.getElementById('spectateControls');
  if (controls) controls.classList.remove('hidden');
  this._refreshSpectateOptions();
};

MultiplayerLobby.prototype._markFinished = function() {
  if (this.finished || this.roundEnded) return;
  this.finished = true;
  if (this.game) {
    this.ownSpectateSnapshot = this._createSpectateSnapshot();
    this.game.multiplayerReadOnly = true;
    this.game.isPaused = true;
    this._setCityControlsLocked(true);
    if (this.game.dialogOpen && this.game._openWindow && this.game[this.game._openWindow]) {
      try { this.game[this.game._openWindow].close(); } catch (error) {}
      this.game.dialogOpen = false;
      this.game._openWindow = null;
    }
    if (this.game.inputStatus) this.game.inputStatus.clearTool();
    var pauseButton = document.getElementById('pauseRequest');
    if (pauseButton) pauseButton.disabled = true;
  }
  var disasterSidebar = document.getElementById('disasterSidebar');
  if (disasterSidebar) disasterSidebar.classList.add('hidden');
  this._showSpectateControls();
  this._notify('You reached the goal! Your city is now locked. You can spectate players still competing.');
};

MultiplayerLobby.prototype._markEliminated = function(playerName) {
  if (this.eliminated) return;
  this.eliminated = true;
  if (this.game) {
    this.ownSpectateSnapshot = this._createSpectateSnapshot();
    this.game.multiplayerReadOnly = true;
    this.game.isPaused = true;
    this._setCityControlsLocked(true);
    if (this.game.dialogOpen && this.game._openWindow && this.game[this.game._openWindow]) {
      try { this.game[this.game._openWindow].close(); } catch (error) {}
      this.game.dialogOpen = false;
      this.game._openWindow = null;
    }
    if (this.game.inputStatus) this.game.inputStatus.clearTool();
    var pauseButton = document.getElementById('pauseRequest');
    if (pauseButton) pauseButton.disabled = true;
  }
  if (this.progressTimer) window.clearInterval(this.progressTimer);
  var disasterSidebar = document.getElementById('disasterSidebar');
  if (disasterSidebar) disasterSidebar.classList.add('hidden');
  if (this.spectateStateTimer) Object.keys(this.spectators).forEach(function(spectatorId) { this._sendSpectateSnapshot(spectatorId); }, this);
  this._showSpectateControls();
  this._notify((playerName || this.name) + ' has been eliminated. You can spectate the remaining players.');
};

MultiplayerLobby.prototype._startSpectating = function() {
  if ((!this.roundEnded && !this.eliminated && !this.finished) || !this.game) return;
  var select = document.getElementById('spectatePlayerSelect');
  var target = select && select.value;
  if (!target || !this.players.some(function(player) { return player.id === target && !player.finished && !player.eliminated; })) {
    this._notify('Choose a player who is still in the game.');
    return;
  }
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  if (!this.ownSpectateSnapshot) this.ownSpectateSnapshot = this._createSpectateSnapshot();
  this.spectatingPlayerId = target;
  Object.keys(this.cursorNodes).forEach(function(id) {
    var node = this.cursorNodes[id];
    if (node && node.parentNode) node.parentNode.removeChild(node);
    delete this.cursorNodes[id];
    delete this.remoteCursorPositions[id];
  }, this);
  var player = this.players.find(function(entry) { return entry.id === target; });
  var returnButton = document.getElementById('returnToOwnCityButton');
  if (returnButton) returnButton.classList.remove('hidden');
  this._send({type: 'spectate-request', targetPlayer: target, requester: this.playerId});
  this._notify('Requesting ' + (player ? player.name : 'player') + "'s city…");
};

MultiplayerLobby.prototype._returnToOwnCity = function() {
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  this.spectatingPlayerId = null;
  if (this.ownSpectateSnapshot) this._applySpectateSnapshot(this.ownSpectateSnapshot, true);
  var returnButton = document.getElementById('returnToOwnCityButton');
  if (returnButton) returnButton.classList.add('hidden');
  Object.keys(this.cursorNodes).forEach(function(id) {
    var node = this.cursorNodes[id];
    if (node && node.parentNode) node.parentNode.removeChild(node);
    delete this.cursorNodes[id];
    delete this.remoteCursorPositions[id];
  }, this);
  this._notify('Returned to your own city. Your city is locked because the game has ended.');
};

MultiplayerLobby.prototype._startCountdown = function() {
  var remaining = this.timeLimit;
  var self = this;
  var output = document.getElementById('competitiveTimer');
  var update = function() {
    var minutes = Math.floor(remaining / 60);
    var seconds = remaining % 60;
    output.textContent = 'Time left: ' + minutes + ':' + String(seconds).padStart(2, '0');
    if (remaining <= 0) {
      window.clearInterval(self.countdown);
      if (self.isHost) {
        var winner = self.players.slice().sort(function(a, b) {
          var aValue = Number(a.population || 0);
          var bValue = Number(b.population || 0);
          return bValue - aValue;
        })[0];
        if (winner) self._announceWinner(winner.name);
      }
      return;
    }
    remaining--;
  };
  update();
  this.countdown = window.setInterval(update, 1000);
};

MultiplayerLobby.prototype._fillDisasterTargets = function() {
  var select = document.getElementById('disasterTarget');
  if (!select) return;
  select.innerHTML = '';
  this.players.filter(function(player) { return player.id !== this.playerId && !player.finished && !player.eliminated; }, this).forEach(function(player) {
    var option = document.createElement('option');
    option.value = player.id;
    option.textContent = player.name;
    select.appendChild(option);
  });
};

MultiplayerLobby.prototype._sendDisaster = function(disaster) {
  if (!this.game || this.mode !== 'versus' || this.roundEnded || this.eliminated) return;
  var target = document.getElementById('disasterTarget').value;
  var opponent = this.players.find(function(player) { return player.id === target && player.id !== this.playerId && !player.finished && !player.eliminated; }, this);
  if (!target || !opponent) return this._notify('Choose an opponent. You cannot target your own city.');
  var budget = this.game.simulation.budget;
  if (budget.totalFunds < 10000) {
    return this._notify('Not enough money for ' + disaster + '. It costs $10,000; you only have $' + budget.totalFunds.toLocaleString() + '.');
  }
  budget.spend(10000);
  this._send({type: 'disaster', target: target, disaster: disaster});
  this._notify(disaster + ' sent for $10,000.');
};
MultiplayerLobby.prototype.requestSharedDisaster = function(disaster) {
  if (!this.started || this.mode !== 'cooperate' || !this.game) return false;
  var allowed = ['Monster', 'Fire', 'Flood', 'Crash', 'Meltdown', 'Tornado'];
  if (allowed.indexOf(disaster) === -1) return false;
  if (this.isHost) {
    var position = this._applyDisaster(disaster, false, this.name);
    this._sendSharedState();
    this._send({type: 'shared-disaster', disaster: disaster, playerName: this.name, position: position});
  } else {
    this._send({type: 'shared-disaster-request', id: this.playerId, disaster: disaster});
  }
  return true;
};

MultiplayerLobby.prototype._applyDisaster = function(disaster, remote, playerName, position) {
  if (!this.game) return null;
  var simulation = this.game.simulation;
  var spriteManager = simulation.spriteManager;
  var previousSharedDisaster = this.game._applyingSharedDisaster;
  this.game._applyingSharedDisaster = !!remote;
  try {
    switch (disaster) {
      case 'Monster':
        if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) spriteManager.makeMonsterAt(position.x, position.y);
        else spriteManager.makeMonster();
        break;
      case 'Fire': simulation.disasterManager.makeFire(); break;
      case 'Flood': simulation.disasterManager.makeFlood(); break;
      case 'Crash': simulation.disasterManager.makeCrash(); break;
      case 'Meltdown': simulation.disasterManager.makeMeltdown(); break;
      case 'Tornado':
        spriteManager.makeTornado(position && position.x, position && position.y, !!remote);
        break;
      default: return null;
    }
  } finally {
    this.game._applyingSharedDisaster = previousSharedDisaster;
  }
  var spriteType = disaster === 'Tornado' ? 6 : (disaster === 'Monster' ? 5 : null);
  var sprite = spriteType === null ? null : spriteManager.getSprite(spriteType);
  var result = sprite ? {x: sprite.worldX, y: sprite.worldY} : null;
  var actor = String(playerName || this.name || 'A player').slice(0, 15);
  this._notify(actor + ' started a ' + disaster + ' disaster.');
  return result;
};

MultiplayerLobby.prototype.leave = function(announce) {
  announce = announce !== false;
  if (this._joinTimeout) window.clearTimeout(this._joinTimeout);
  this._joinTimeout = null;
  if (announce && this.channel) this._send({type: 'player-left', id: this.playerId});
  if (this.spectatingPlayerId) this._send({type: 'spectate-stop', targetPlayer: this.spectatingPlayerId, requester: this.playerId});
  if (this.spectateStateTimer) window.clearInterval(this.spectateStateTimer);
  if (this.channel) this.channel.close();
  this.channel = null;
  if (this._heartbeatTimer) window.clearInterval(this._heartbeatTimer);
  if (this.progressTimer) window.clearInterval(this.progressTimer);
  if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
  if (this.remoteCursorRefreshTimer) window.clearInterval(this.remoteCursorRefreshTimer);
  if (this.countdown) window.clearInterval(this.countdown);
  if (this._pointerMove) {
    var canvas = document.getElementById('MicropolisCanvas');
    if (canvas) canvas.removeEventListener('pointermove', this._pointerMove);
  }
  if (this._positionCursorLayer) {
    window.removeEventListener('resize', this._positionCursorLayer);
    window.removeEventListener('scroll', this._positionCursorLayer, true);
  }
  if (this.cursorLayer && this.cursorLayer.parentNode) this.cursorLayer.parentNode.removeChild(this.cursorLayer);
  document.getElementById('lobbyPanel').classList.add('hidden');
  document.getElementById('competitiveStatus').classList.add('hidden');
  document.getElementById('disasterSidebar').classList.add('hidden');
  document.getElementById('spectateControls').classList.add('hidden');
  document.getElementById('multiplayerMenu').classList.remove('hidden');
  this.started = false;
};

export { MultiplayerLobby };