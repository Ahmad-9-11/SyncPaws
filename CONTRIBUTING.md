# Contributing to SyncPaws

Thank you for your interest in contributing to **SyncPaws**! We welcome bug reports, feature requests, documentation improvements, and pull requests.

---

## 🛠️ Development Setup

SyncPaws is built with **Electron**, **TypeScript**, **React**, **Vite**, and **Tailwind CSS**.

### Prerequisites
- **Node.js** >= 18.0.0
- **pnpm** >= 9.0.0 (recommended)

### Getting Started

1. **Fork and clone the repository:**
   ```bash
   git clone https://github.com/Ahmad-9-11/SyncPaws.git
   cd SyncPaws
   ```

2. **Install dependencies:**
   ```bash
   pnpm install
   ```

3. **Generate application icons and assets:**
   ```bash
   pnpm run assets:icons
   ```

4. **Start the development environment:**
   ```bash
   pnpm run dev
   ```

---

## 🧪 Testing & Validation

Before submitting a Pull Request, ensure that all tests and type checks pass:

- **Run unit tests:**
  ```bash
  pnpm test
  ```
- **Run TypeScript typecheck:**
  ```bash
  pnpm run typecheck
  ```
- **Lint & format checks:**
  ```bash
  pnpm run lint
  pnpm run format:check
  ```

---

## 📦 Building Executables

To build standalone Windows binaries and installers:

- **Unpacked portable folder:**
  ```bash
  pnpm run build:unpack
  ```
- **Full Windows installer & portable executable:**
  ```bash
  pnpm run package:win
  ```
Output files will be generated in the `dist/` directory:
- `SyncPaws-Setup-<version>-x64.exe` (NSIS installer)
- `SyncPaws-Portable-<version>-x64.exe` (Standalone portable single-file executable)

---

## 🔒 Security & Privacy Policy

SyncPaws is designed around **Privacy by Design**:
- Never add code that relays, logs, or transmits message contents to external servers.
- Platform sessions must always run in isolated partition storage (`persist:<platform_id>`).
- API keys, if provided by the user, must be encrypted locally via OS `safeStorage`.

---

## 📜 Code of Conduct

Please maintain a kind, respectful, and constructive environment for all contributors.
