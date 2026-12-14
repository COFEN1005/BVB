// Target: Ozobot DRVKit / Arduino-ESP32 3.3.12 / USB-OTG (TinyUSB).
#include <Arduino.h>
#include <BLEDevice.h>
#if defined(CONFIG_BLUEDROID_ENABLED)
#include <BLE2902.h>
#endif
#include <BLEServer.h>
#include <BLEUtils.h>
#include <atomic>
#include "USB.h"
#include "USBHIDKeyboard.h"
#include "USBHIDMouse.h"
#include "USBHIDConsumerControl.h"
#include "tusb.h"
#include "BridgeProtocol.h"
#include "HidSequence.h"
#include "AsciiKeys.h"

#if !defined(CONFIG_IDF_TARGET_ESP32S3)
#error This sketch requires an ESP32-S3.
#endif
#if !defined(ARDUINO_USB_MODE) || ARDUINO_USB_MODE == 1
#error Select USB-OTG (TinyUSB), not Hardware CDC and JTAG.
#endif

static constexpr char DEVICE_NAME[] = "ESP-BVB Bridge";
static constexpr char SERVICE_UUID[] = "7f510001-6f3b-4f37-9d9a-6c7f5f11b001";
static constexpr char WRITE_UUID[] = "7f510002-6f3b-4f37-9d9a-6c7f5f11b001";
static constexpr char STATUS_UUID[] = "7f510003-6f3b-4f37-9d9a-6c7f5f11b001";
static constexpr char CAPS_UUID[] = "7f510004-6f3b-4f37-9d9a-6c7f5f11b001";
static constexpr char MOUSE_UUID[] = "7f510005-6f3b-4f37-9d9a-6c7f5f11b001";
static constexpr char KEY_UUID[] = "7f510006-6f3b-4f37-9d9a-6c7f5f11b001";

static constexpr char PAD_UUID[] = "7f510007-6f3b-4f37-9d9a-6c7f5f11b001";

USBHIDKeyboard Keyboard;
USBHIDMouse Mouse;
USBHIDConsumerControl Consumer;
BLECharacteristic *statusCharacteristic = nullptr;
std::atomic<uint32_t> generation{0};
std::atomic<bool> connected{false}, overflowed{false}, usbInterrupted{false}, executing{false};
struct Packet { uint32_t generation; bool duringExecution; bool mouse; bool key; uint8_t length; uint8_t data[20]; };
QueueHandle_t packetQueue;
uint32_t bootId, observedGeneration = 0, requestGeneration = 0;
uint8_t gamepadMaskHeld = 0, gamepadUsages[4] = {};
// A direction and multiple custom slots may share the same physical key.
uint8_t padSlots[3] = {}, owners[83] = {};
void setPadUsage(uint8_t usage, bool pressed) {
  if (!usage || usage >= sizeof(owners)) return;
  if (pressed) {
    if (owners[usage]++ == 0) Keyboard.pressRaw(usage);
  } else if (owners[usage] && --owners[usage] == 0) Keyboard.releaseRaw(usage);
}
void resetPadState() {
  gamepadMaskHeld = 0;
  memset(padSlots, 0, sizeof(padSlots));
  memset(owners, 0, sizeof(owners));
}
bool gamepadShiftHeld = false, gamepadCtrlHeld = false;
uint8_t capsSnapshot[16] = {};
portMUX_TYPE capsMux = portMUX_INITIALIZER_UNLOCKED;

void notifyStatus(uint8_t event, uint32_t id, uint8_t reason) {
  uint8_t status[7] = {0xc2, event, 0, 0, 0, 0, reason};
  bvb::put32(status+2, id);
  if (statusCharacteristic && connected.load()) {
    statusCharacteristic->setValue(status, sizeof(status));
    statusCharacteristic->notify();
  }
}
bvb::Protocol protocol(notifyStatus);

void publishCaps() {
  uint8_t value[16] = {'B', 'V', 'B', '2', 255, uint8_t(protocol.state), 0, 16};
  bvb::put32(value+8, bootId); bvb::put32(value+12, protocol.highWater);
  portENTER_CRITICAL(&capsMux);
  memcpy(capsSnapshot, value, sizeof(value));
  portEXIT_CRITICAL(&capsMux);
}

class CapabilityCallbacks : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic *characteristic) override {
    uint8_t value[16];
    portENTER_CRITICAL(&capsMux);
    memcpy(value, capsSnapshot, sizeof(value));
    portEXIT_CRITICAL(&capsMux);
    characteristic->setValue(value, sizeof(value));
  }
};
class WriteCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    const String value = characteristic->getValue();
    if (!connected.load() || value.length() == 0 || value.length() > 20) return;
    Packet packet{}; packet.generation = generation.load(); packet.length = value.length();
    packet.duringExecution = executing.load();
    memcpy(packet.data, value.c_str(), packet.length);
    if (xQueueSend(packetQueue, &packet, 0) != pdTRUE) overflowed.store(true);
  }
};
class MouseCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    const uint32_t session = generation.load();
    if (!connected.load() || executing.load()) return;
    const String value = characteristic->getValue();
    if (value.length() != 4) return;
    Packet packet{};
    packet.generation = session;
    packet.mouse = true;
    memcpy(packet.data, value.c_str(), 4);
    if (packet.data[3] <= 10 && xQueueSend(packetQueue, &packet, 0) != pdTRUE) overflowed.store(true);
  }
};
class PadCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    if (!connected.load() || executing.load()) return;
    const String value = characteristic->getValue();
    if (value.length() != 2 || uint8_t(value[0]) >= 3) return;
    const uint8_t usage = uint8_t(value[1]);
    if (!(usage == 0 || (usage >= 4 && usage <= 40) || usage == 43 ||
          (usage >= 58 && usage <= 69) || (usage >= 79 && usage <= 82))) return;
    Packet packet{};
    packet.generation = generation.load();
    packet.key = true;
    packet.length = 2;
    memcpy(packet.data, value.c_str(), 2);
    if (xQueueSend(packetQueue, &packet, 0) != pdTRUE) overflowed.store(true);
  }
};
class KeyCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *characteristic) override {
    if (!connected.load() || executing.load()) return;
    const String value = characteristic->getValue();
    if (value.length() != 1 && value.length() != 3) return;
    const uint8_t command = uint8_t(value[0]);
    if (!((value.length() == 1 && command >= 1 && command <= 12) ||
          (value.length() == 3 && command == 0x10 && uint8_t(value[1]) <= 15 && uint8_t(value[2]) <= 1))) return;
    Packet packet{};
    packet.generation = generation.load();
    packet.key = true;
    packet.length = value.length();
    memcpy(packet.data, value.c_str(), packet.length);
    if (xQueueSend(packetQueue, &packet, 0) != pdTRUE) overflowed.store(true);
  }
};
class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *) override { connected.store(true); }
  void onDisconnect(BLEServer *) override { connected.store(false); generation.fetch_add(1); }
};

// Called during every wait as well as while idle; a second START is rejected
// while Executing. No pending operation can run after the current operation.
void serviceTransport() {
  const uint32_t current = generation.load();
  if (current != observedGeneration) {
    observedGeneration = current; protocol.disconnected(); Keyboard.releaseAll(); Mouse.release(MOUSE_LEFT); Mouse.release(MOUSE_RIGHT); Consumer.release();
    resetPadState(); gamepadShiftHeld = gamepadCtrlHeld = false;
  }
  if (overflowed.exchange(false)) {
    usbInterrupted.store(true); protocol.disconnected();
    xQueueReset(packetQueue); Keyboard.releaseAll(); Mouse.release(MOUSE_LEFT); Mouse.release(MOUSE_RIGHT); Consumer.release();
    resetPadState(); gamepadShiftHeld = gamepadCtrlHeld = false;
  }
  Packet packet;
  // Bounded work prevents a flooding peer from starving cancellation checks.
  for (int i = 0; i < 16 && xQueueReceive(packetQueue, &packet, 0) == pdTRUE; ++i) {
    if (!connected.load() || packet.generation != generation.load()) continue;
    if (packet.key) {
      if (executing.load() || protocol.state != bvb::Idle || !tud_mounted() || tud_suspended()) continue;
      if (packet.length == 2) {
        auto &slot = padSlots[packet.data[0]];
        if (slot != packet.data[1]) {
          setPadUsage(slot, false);
          slot = packet.data[1];
          setPadUsage(slot, true);
        }
        continue;
      }
      if (packet.data[0] == 0x10) {
        const uint8_t mask = packet.data[1], mapping = packet.data[2];
        const uint8_t usages[4] = { mapping ? 0x52 : 0x1a, mapping ? 0x50 : 0x04,
          mapping ? 0x51 : 0x16, mapping ? 0x4f : 0x07 };
        // Keep shared directions down across transitions such as W -> WA -> A.
        uint8_t keep = gamepadMaskHeld & mask;
        for (uint8_t bit = 0; bit < 4; ++bit) {
          const uint8_t flag = 1u << bit;
          if (gamepadUsages[bit] != usages[bit]) keep &= ~flag;
          if ((gamepadMaskHeld & flag) && !(keep & flag)) setPadUsage(gamepadUsages[bit], false);
        }
        for (uint8_t bit = 0; bit < 4; ++bit) {
          gamepadUsages[bit] = usages[bit];
          if ((mask & ~keep) & (1u << bit)) setPadUsage(usages[bit], true);
        }
        gamepadMaskHeld = mask;
        // Keep direction keys held until the next stick state (zero on release).
        continue;
      } else if (packet.data[0] == 9) {
        Keyboard.pressRaw(0xe1); gamepadShiftHeld = true; continue;
      } else if (packet.data[0] == 10) {
        Keyboard.releaseRaw(0xe1); gamepadShiftHeld = false; continue;
      } else if (packet.data[0] == 11) {
        Keyboard.pressRaw(0xe0); gamepadCtrlHeld = true; continue;
      } else if (packet.data[0] == 12) {
        Keyboard.releaseRaw(0xe0); gamepadCtrlHeld = false; continue;
      } else if (packet.data[0] >= 3 && packet.data[0] <= 7) {
        const uint16_t usage[] = {0, 0, 0, CONSUMER_CONTROL_PLAY_PAUSE,
          CONSUMER_CONTROL_SCAN_NEXT, CONSUMER_CONTROL_SCAN_PREVIOUS,
          CONSUMER_CONTROL_VOLUME_DECREMENT, CONSUMER_CONTROL_VOLUME_INCREMENT};
        Consumer.press(usage[packet.data[0]]); delay(25); Consumer.release();
      } else if (packet.data[0] == 1) {
        Keyboard.pressRaw(0x2a); delay(15); Keyboard.releaseRaw(0x2a); continue;
      } else if (packet.data[0] == 8) {
        Keyboard.pressRaw(0x29); delay(15); Keyboard.releaseRaw(0x29); continue;
      } else {
        if (!gamepadShiftHeld) Keyboard.pressRaw(0xe1); // Shift+Enter inserts a line break in chat apps
        Keyboard.pressRaw(0x28); delay(15); Keyboard.releaseRaw(0x28);
        if (!gamepadShiftHeld) Keyboard.releaseRaw(0xe1);
        continue;
      }
    }
    if (packet.mouse) {
      if (executing.load() || protocol.state != bvb::Idle || !tud_mounted() || tud_suspended()) continue;
      const auto x = static_cast<int8_t>(packet.data[0]);
      const auto y = static_cast<int8_t>(packet.data[1]);
      const auto wheel = static_cast<int8_t>(packet.data[2]);
      if (x || y || wheel) Mouse.move(x, y, wheel);
      switch (packet.data[3]) {
        case 1: Mouse.click(MOUSE_LEFT); break;
        case 2: Mouse.click(MOUSE_RIGHT); break;
        case 3: Mouse.press(MOUSE_LEFT); break;
        case 4: Mouse.release(MOUSE_LEFT); break;
        case 5: Mouse.click(MOUSE_BACKWARD); break;
        case 6: Mouse.click(MOUSE_FORWARD); break;
        case 7: Mouse.press(MOUSE_RIGHT); break;
        case 8: Mouse.release(MOUSE_RIGHT); break;
        case 9: Keyboard.pressRaw(0x2c); break;
        case 10: Keyboard.releaseRaw(0x2c); break;
      }
      continue;
    }
    if (packet.duringExecution) {
      const bool start = packet.data[0] == 0xb1 && packet.length == 20;
      if (start || ((packet.data[0] == 0xb2 || packet.data[0] == 0xb3) && packet.length >= 5)) {
        const uint32_t id = bvb::u32(packet.data + (start ? 2 : 1));
        notifyStatus(bvb::Error, id, id <= protocol.highWater ? bvb::Duplicate : bvb::Busy);
      }
      continue;
    }
    const auto before = protocol.state;
    protocol.receive(packet.data, packet.length, millis());
    if (before == bvb::Idle && protocol.state == bvb::Receiving) requestGeneration = packet.generation;
  }
  protocol.tick(millis()); publishCaps();
}

class KeyboardSink {
public:
  KeyboardSink(uint32_t session, uint16_t interval, bool jis) : session_(session), interval_(interval), jis_(jis) {}
  bool pause(uint32_t ms) {
    const uint32_t start = millis();
    do {
      serviceTransport();
      if (!connected.load() || generation.load() != session_ || usbInterrupted.load() || !tud_mounted() || tud_suspended()) { release(); return false; }
      delay(2);
    } while (uint32_t(millis() - start) < ms);
    return true;
  }
  void release() { Keyboard.releaseAll(); }
  bool character(uint8_t c) {
    if (!pause(0)) return false;
    const auto key = bvb::asciiKey(c, jis_);
    if (!key.usage) return false;
    if (key.shift) Keyboard.pressRaw(0xe1);
    const bool ok = Keyboard.pressRaw(key.usage) != 0;
    const bool held = pause(8); release();
    return ok && held && pause(interval_);
  }
  bool enter() { return character('\n'); }
  bool imeOff() {
    if (!pause(0)) return false;
    // HID LANG2 maps to VK_IME_OFF on Japanese Windows keyboards; it is not a toggle.
    const bool ok = Keyboard.pressRaw(0x91) != 0;
    const bool held = pause(25); release();
    return ok && held && pause(120);
  }
  bool unicodeHex(uint32_t code) {
    if (!pause(0)) return false;
    release();
    if (!Keyboard.pressRaw(0xe2)) return false; // left Alt
    auto tap = [&](uint8_t usage) {
      if (!pause(15) || !Keyboard.pressRaw(usage) || !pause(15)) return false;
      Keyboard.releaseRaw(usage); // keep Alt held
      return pause(interval_);
    };
    if (!tap(0x57)) { release(); return false; } // numeric keypad +
    char digits[4];
    for (int i = 3; i >= 0; --i) {
      const uint8_t nibble = code & 15;
      digits[i] = nibble < 10 ? '0' + nibble : 'A' + nibble - 10;
      code >>= 4;
    }
    for (char digit : digits) {
      // Windows HexNumpad requires keypad usages for 0-9 while Alt is held;
      // sending the top-row number usages can leave the hex code as plain text.
      const uint8_t usage = digit >= '0' && digit <= '9'
        ? (digit == '0' ? 0x62 : uint8_t(0x58 + (digit - '0')))
        : bvb::asciiKey(digit, jis_).usage;
      if (!usage || !tap(usage)) { release(); return false; }
    }
    release(); // releasing Alt commits the Unicode character
    return pause(200);
  }
  bool chord(bvb::Modifier modifier, uint8_t key) {
    if (!pause(0)) return false;
    release();
    Keyboard.press(modifier == bvb::Control ? KEY_LEFT_CTRL : modifier == bvb::Alt ? KEY_LEFT_ALT : KEY_LEFT_GUI);
    bool ok = pause(25);
    if (ok) ok = Keyboard.press(key) != 0 && pause(25);
    release();
    return ok && pause(interval_);
  }
private:
  uint32_t session_;
  uint16_t interval_;
  bool jis_;
};

void setup() {
  Serial.begin(115200);
  packetQueue = xQueueCreate(16, sizeof(Packet));
  if (!packetQueue) { while (true) delay(1000); }
  bootId = esp_random(); publishCaps();
  USB.productName("BVB PC Keyboard");
  USB.onEvent([](void *, esp_event_base_t, int32_t event, void *) {
    if (event == ARDUINO_USB_STOPPED_EVENT || event == ARDUINO_USB_SUSPEND_EVENT) usbInterrupted.store(true);
  });
  Keyboard.begin(KeyboardLayout_en_US);
  Mouse.begin();
  Consumer.begin();
  USB.begin();
  BLEDevice::init(DEVICE_NAME);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks()); server->advertiseOnDisconnect(true);
  BLEService *service = server->createService(SERVICE_UUID);
  auto *write = service->createCharacteristic(WRITE_UUID, BLECharacteristic::PROPERTY_WRITE);
  write->setCallbacks(new WriteCallbacks());
  statusCharacteristic = service->createCharacteristic(STATUS_UUID, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
#if defined(CONFIG_BLUEDROID_ENABLED)
  statusCharacteristic->addDescriptor(new BLE2902());
#endif
  auto *caps = service->createCharacteristic(CAPS_UUID, BLECharacteristic::PROPERTY_READ);
  caps->setCallbacks(new CapabilityCallbacks()); caps->setValue(capsSnapshot, sizeof(capsSnapshot));
  auto *mouse = service->createCharacteristic(MOUSE_UUID, BLECharacteristic::PROPERTY_WRITE);
  mouse->setCallbacks(new MouseCallbacks());
  auto *key = service->createCharacteristic(KEY_UUID, BLECharacteristic::PROPERTY_WRITE);
  key->setCallbacks(new KeyCallbacks());
  auto *pad = service->createCharacteristic(PAD_UUID, BLECharacteristic::PROPERTY_WRITE);
  pad->setCallbacks(new PadCallbacks());
  service->start();
  BLEAdvertising *advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE_UUID); advertising->setScanResponse(true);
  advertising->setMinPreferred(0x06); advertising->setMaxPreferred(0x12);
  BLEDevice::startAdvertising();
}

void loop() {
  serviceTransport();
  if (protocol.begin()) {
    executing.store(true);
    Mouse.release(MOUSE_LEFT); Mouse.release(MOUSE_RIGHT);
    publishCaps();
    usbInterrupted.store(false);
    KeyboardSink sink(requestGeneration, protocol.request.keyMs, protocol.request.layout == 1);
    const bool ok = bvb::runHid(protocol.request, sink);
    Keyboard.releaseAll();
    resetPadState(); gamepadShiftHeld = gamepadCtrlHeld = false;
    protocol.complete(ok); publishCaps();
    executing.store(false);
  }
  delay(2);
}
