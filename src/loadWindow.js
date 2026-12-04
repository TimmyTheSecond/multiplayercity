import { ModalWindow } from './modalWindow.js';
import { Storage } from './storage.js';

var LoadWindow = ModalWindow(function() {
  var list = document.getElementById('loadSlotsList');
  var self = this;
  document.getElementById('closeLoadSlots').addEventListener('click', function() { self.close(); });
  list.addEventListener('click', function(event) {
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var id = button.getAttribute('data-id');
    if (button.getAttribute('data-action') === 'load') {
      var data = Storage.getSaveSlot(id);
      if (data && self.onLoad) {
        self.close();
        self.onLoad(data);
      }
    } else if (button.getAttribute('data-action') === 'delete') {
      var slot = Storage.getSaveSlots().find(function(entry) { return entry.id === id; });
      if (!slot || !window.confirm('Delete "' + slot.name + '"? This cannot be undone.')) return;
      Storage.deleteSaveSlot(id);
      self.render();
      var loadButton = document.getElementById('splashLoad');
      if (loadButton) loadButton.disabled = Storage.getSaveSlots().length === 0;
    }
  });
});

LoadWindow.prototype.render = function() {
  var list = document.getElementById('loadSlotsList');
  list.style.maxHeight = '45vh';
  list.style.overflowY = 'auto';
  var slots = Storage.getSaveSlots();
  list.innerHTML = '';
  if (!slots.length) {
    list.textContent = 'No saved games available.';
    return;
  }
  slots.forEach(function(slot) {
    var row = document.createElement('div');
    row.className = 'saveSlotRow padding10';
    row.style.borderBottom = '1px solid #bbb';
    var title = document.createElement('strong');
    title.textContent = slot.name;
    var date = document.createElement('small');
    date.textContent = 'Saved ' + new Date(slot.updatedAt).toLocaleString();
    var load = document.createElement('button');
    load.type = 'button';
    load.textContent = 'Load';
    load.className = 'dialogOK';
    load.style.margin = '6px 6px 0 0';
    load.setAttribute('data-action', 'load');
    load.setAttribute('data-id', slot.id);
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.className = 'cancel';
    remove.style.marginTop = '6px';
    remove.setAttribute('data-action', 'delete');
    remove.setAttribute('data-id', slot.id);
    row.appendChild(title);
    row.appendChild(document.createElement('br'));
    row.appendChild(date);
    row.appendChild(document.createElement('br'));
    row.appendChild(load);
    row.appendChild(remove);
    list.appendChild(row);
  });
};

LoadWindow.prototype.open = function(onLoad) {
  this.onLoad = onLoad;
  this.render();
  this._toggleDisplay();
};

LoadWindow.prototype.close = function() {
  this._toggleDisplay();
};

export { LoadWindow };
