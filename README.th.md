<div align="center">

[English](README.md) · **ไทย**

# Ai-Company — แพลตฟอร์มองค์กร AI แบบ Multi-User บน DeepSeek Harness

**ระบบบริษัท AI แบบ Self-hosted แยก Workspace ของแต่ละคนอย่างปลอดภัย มีเพื่อนร่วมงาน AI พร้อมคอมพิวเตอร์ส่วนตัว โทรคุยเสียงภาษาไทย/อังกฤษ และระบบควบคุมระดับองค์กรครบในเครื่องเดียว**

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL%20v3-blue.svg)](LICENSE)
![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Docker Compose](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED?logo=docker&logoColor=white)
![Sandbox: gVisor](https://img.shields.io/badge/sandbox-gVisor%20(runsc)-4285F4)
![Engine: DeepSeek Harness 0.3.0-rc.2](https://img.shields.io/badge/engine-dsh%200.3.0--rc.2-6f42c1)

[เริ่มต้นติดตั้งอย่างรวดเร็ว](#เริ่มต้นติดตั้งอย่างรวดเร็ว) · [ความสามารถหลัก](#ความสามารถหลัก) · [สถาปัตยกรรมระบบ](#สถาปัตยกรรมระบบ) · [รูปแบบการใช้งานแต่ละส่วน](#รูปแบบการใช้งานแต่ละส่วน) · [คู่มือดูแลระบบ](docs/operations.md)

</div>

**Ai-Company** เปลี่ยนเซิร์ฟเวอร์ Ubuntu เพียงเครื่องเดียวให้เป็นระบบทำงานร่วมกับทีม AI สำหรับองค์กร โดยใช้ **DeepSeek Harness (`dsh`)** เป็นแกนหลัก พนักงานทุกคนจะได้ Workspace ส่วนตัวที่รันแยกใน **gVisor (`runsc`)** ซึ่งไม่สามารถออกอินเทอร์เน็ตหรือเข้าถึงเครือข่ายภายในโดยตรงได้ สามารถทำงานร่วมกับเพื่อนร่วมงาน AI (AI Teammates) ผ่านห้องประชุม, แชร์ไฟล์, ตั้งเวลาทำงานอัตโนมัติ, เชื่อมต่อ MCP/Connectors, โทรคุยด้วยเสียงภาษาไทย/อังกฤษ และดูหน้าจอคอมพิวเตอร์ของ AI ผ่าน noVNC ได้ทันที ขณะที่ผู้ดูแลระบบควบคุมโมเดล, โควตา Token, รายการเว็บไซต์ที่อนุญาต, 2FA และ Audit Log ได้จากหน้า Admin Console แยกต่างหาก

![หน้า My AI Team แสดงโต๊ะทำงานและสถานะของเพื่อนร่วมงาน AI](docs/images/my-ai-team.png)

## สารบัญ

- [ความสามารถหลัก](#ความสามารถหลัก)
- [ภาพตัวอย่างหน้าจอ](#ภาพตัวอย่างหน้าจอ)
- [สถาปัตยกรรมระบบ](#สถาปัตยกรรมระบบ)
  - [ภาพรวมโครงสร้างและเครือข่าย](#ภาพรวมโครงสร้างและเครือข่าย)
  - [การแยกเครือข่ายและระบบ Proxy](#การแยกเครือข่ายและระบบ-proxy)
  - [โครงสร้างการทำงานของทีม AI](#โครงสร้างการทำงานของทีม-ai)
  - [ตารางบริการภายในระบบ](#ตารางบริการภายในระบบ)
- [รูปแบบการใช้งานแต่ละส่วน](#รูปแบบการใช้งานแต่ละส่วน)
  - [1. การเข้าใช้งานครั้งแรกและ Admin Console](#1-การเข้าใช้งานครั้งแรกและ-admin-console)
  - [2. การตั้งค่าโมเดล, Provider และ Web Search](#2-การตั้งค่าโมเดล-provider-และ-web-search)
  - [3. การจัดการผู้ใช้, กลุ่มสิทธิ์, โควตา และ 2FA](#3-การจัดการผู้ใช้-กลุ่มสิทธิ์-โควตา-และ-2fa)
  - [4. หน้าผู้ใช้และ My AI Team](#4-หน้าผู้ใช้และ-my-ai-team)
  - [5. คอมพิวเตอร์ของเพื่อนร่วมงาน AI (noVNC)](#5-คอมพิวเตอร์ของเพื่อนร่วมงาน-ai-novnc)
  - [6. การโทรคุยเสียงและสั่งงานด้วยเสียง](#6-การโทรคุยเสียงและสั่งงานด้วยเสียง)
  - [7. Skills, Connectors และ Programs](#7-skills-connectors-และ-programs)
  - [8. การดูแลระบบ: Backup, Watchdog และการอัปเกรด](#8-การดูแลระบบ-backup-watchdog-และการอัปเกรด)
- [เริ่มต้นติดตั้งอย่างรวดเร็ว](#เริ่มต้นติดตั้งอย่างรวดเร็ว)
- [โครงสร้างไฟล์ใน Repository](#โครงสร้างไฟล์ใน-repository)
- [สิ่งที่ไม่ได้รวมไว้ใน Repository นี้](#สิ่งที่ไม่ได้รวมไว้ใน-repository-นี้)
- [เอกสารเพิ่มเติม](#เอกสารเพิ่มเติม)
- [ผู้ร่วมพัฒนา (Contributors)](#ผู้ร่วมพัฒนา-contributors)
- [สัญญาอนุญาต (License)](#สัญญาอนุญาต-license)

## ความสามารถหลัก

- **Workspace แยกส่วนตัวต่อผู้ใช้:** ผู้ใช้แต่ละคนมี container `dsh-user` ของตัวเอง รันภายใต้ **gVisor (`runsc`)** พร้อม volume เก็บข้อมูลถาวร (`/data`) และไม่มีเส้นทางออกอินเทอร์เน็ตหรือ LAN โดยตรง
- **เพื่อนร่วมงาน AI และโครงสร้างแผนก:** จัดกลุ่ม AI Teammates ตามแผนกและบทบาท (มีเทมเพลตพร้อมใช้ 29 บทบาท พร้อมภาพตัวละคร) ทำงานร่วมกันในห้องแชท แบ่งงานเป็นโปรเจ็ค และตั้งเวลาทำงานอัตโนมัติได้
- **คอมพิวเตอร์ส่วนตัวของ AI (Teammate Computers):** ให้ AI มีเครื่องคอมพิวเตอร์และเบราว์เซอร์ส่วนตัวใน sandbox พร้อมโฟลเดอร์ที่แชร์กับผู้ใช้ และเปิดดูหรือควบคุมหน้าจอสดได้ผ่าน **noVNC**
- **ระบบเสียงภาษาไทย/อังกฤษบน GPU (ทางเลือก):** ใช้ **Faster-Whisper large-v3 turbo** (ฟังเสียง) และ **VoxCPM2** (พูดเสียงภาษาไทย/อังกฤษ, Apache-2.0) รันแบบ offline ภายในเครื่อง ไม่ส่งเสียงออกนอกองค์กร
- **ระบบค้นหาเว็บส่วนตัว (SearXNG):** รันแบบ read-only และ non-root บนเครือข่ายแยก ค้นหาข้อมูลเว็บได้โดยไม่ส่งคำค้นหาไปให้ผู้ให้บริการ LLM และกันการเข้าถึง IP ภายในองค์กร
- **ควบคุมคีย์และโควตาจากศูนย์กลาง:** API Key ของ LLM ไม่เคยถูกส่งเข้า container ของผู้ใช้ ทุกคำขอผ่าน **LLM Proxy (`:8090`)** เพื่อตรวจสอบสิทธิ์และนับ Token ส่วนการออกเว็บผ่าน **Egress Proxy (`:3128`)** ตามรายการที่แอดมินอนุญาต
- **คลัง Skills และ MCP Connectors:** มีระบบสแกนความปลอดภัยของ Skill อัตโนมัติ (`skill-scan.ts`) และรองรับ Connectors / MCP มากกว่า 100 รายการ
- **ระบบดูแลและกู้คืนอัตโนมัติ:** มี Firewall แยก bridge (`deploy/firewall.sh`), Watchdog ตรวจสอบทุก 2 นาที และ Backup ฐานข้อมูลอัตโนมัติทุกวัน

## ภาพตัวอย่างหน้าจอ

| | |
|---|---|
| **หน้าเข้าสู่ระบบ (Sign-in Portal)** พร้อมระบบ 2FA และบันทึก Audit Log | **Admin Overview** แสดงสถานะบริการ, Sandbox runtime และกราฟ Token รายวัน |
| ![หน้าเข้าสู่ระบบ](docs/images/login.png) | ![หน้า Admin Overview](docs/images/admin-overview.png) |
| **โครงสร้างทีม AI (AI Workforce)** จัดการบทบาทและแผนกของทั้งองค์กร | **คอมพิวเตอร์ของ AI (Teammate Computers)** ดูสถานะ CPU/RAM และอนุมัติเว็บไซต์ |
| ![หน้าโครงสร้างทีม AI](docs/images/admin-workforce.png) | ![หน้าจัดการ Teammate Computers](docs/images/admin-computers.png) |
| **Models, Providers & Voices** จัดการคีย์ LLM Proxy และเสียงพูดภาษาไทย/อังกฤษ | **ผู้ใช้และโควตา (Users & Quotas)** ติดตาม Token, Workspace และสถานะ 2FA |
| ![หน้าจัดการโมเดลและเสียง](docs/images/admin-models.png) | ![หน้าจัดการผู้ใช้และโควตา](docs/images/admin-users.png) |
| **ผังทีม AI ส่วนตัว (Team Chart)** ดูโครงสร้างทีม AI ของพนักงาน | **Audit Log** บันทึกทุกการล็อกอิน การปรับสิทธิ์ และการบล็อก Egress |
| ![หน้าผังทีม AI](docs/images/team-chart.png) | ![หน้า Audit Log](docs/images/admin-audit.png) |

## สถาปัตยกรรมระบบ

### ภาพรวมโครงสร้างและเครือข่าย

ทุกบริการรันผ่าน Docker Compose บนเซิร์ฟเวอร์เครื่องเดียว โดยมี **Caddy** เป็นประตูหน้าเพียงจุดเดียว (`:443` สำหรับผู้ใช้ และ `:8443` สำหรับผู้ดูแลระบบ) ส่วนฐานข้อมูล, ระบบเสียง, ระบบค้นหา และ Workspace ของผู้ใช้จะอยู่ในเครือข่ายภายในทั้งหมด

```mermaid
flowchart LR
    user["พนักงาน / ผู้ใช้<br/>(Browser)"]
    admin["ผู้ดูแลระบบ<br/>(Browser)"]

    subgraph host["Ai-Company Server · Ubuntu 24.04"]
        caddy["Caddy 2<br/>HTTPS (TLS internal)<br/>:443 User · :8443 Admin"]

        subgraph control["Control Plane (dsh-platform)"]
            plane["Gateway & API<br/>:8080 User · :8081 Admin<br/>Auth + 2FA · Orchestrator"]
            llmproxy["LLM Proxy<br/>:8090<br/>API Keys · Quotas · Usage"]
            egress["Egress Proxy<br/>:3128<br/>Allowlist · กัน SSRF"]
        end

        pg[("PostgreSQL 17<br/>Users · Teams · Audit<br/>(backend net)")]
        voice["Voice Server (GPU)<br/>Whisper v3 Turbo + VoxCPM2<br/>(backend net · offline)"]
        searx["SearXNG<br/>Read-Only · Non-Root<br/>(search net)"]

        subgraph sandbox["Sandbox Network แยกอิสระ (dsh-users · gVisor runsc)"]
            ws1["Workspace ผู้ใช้ A<br/>dsh-user (:3080)<br/>Volume dsh-vol-A"]
            ws2["Workspace ผู้ใช้ B<br/>dsh-user (:3080)<br/>Volume dsh-vol-B"]
            pc1["Teammate Computer<br/>dsh-computer<br/>Browser + noVNC"]
        end
    end

    llmApi["LLM Providers<br/>(DeepSeek / Anthropic /<br/>Private Gateway)"]
    web["Public Internet<br/>(เว็บที่อนุญาต &<br/>Search Engines)"]

    user -- "HTTPS :443" --> caddy
    admin -- "HTTPS :8443" --> caddy
    caddy --> plane

    plane --> pg
    plane -. "ASR / TTS" .-> voice
    plane --> searx
    plane -- "Proxy UI & API" --> ws1
    plane -- "Proxy UI & API" --> ws2
    plane -- "noVNC & Control" --> pc1

    ws1 -- "LLM เท่านั้น (:8090)" --> llmproxy
    ws1 -- "Web เท่านั้น (:3128)" --> egress
    ws2 -- "LLM เท่านั้น (:8090)" --> llmproxy
    pc1 -- "Web เท่านั้น (:3128)" --> egress

    llmproxy --> llmApi
    egress --> web
    searx -- "Public เท่านั้น<br/>(กัน LAN/Metadata)" --> web
```

### การแยกเครือข่ายและระบบ Proxy

```mermaid
flowchart LR
    ws["gVisor Container<br/>(Workspace / Computer)"]
    fw{"Host iptables<br/>DOCKER-USER"}
    llm["Platform LLM Proxy<br/>172.30.0.2:8090"]
    eg["Platform Egress Proxy<br/>172.30.0.2:3128"]
    drop["DROP<br/>(Workspace อื่น,<br/>LAN, Metadata IPs)"]
    prov["Upstream LLM API<br/>(ใส่ API Key จริงที่นี่)"]
    site["เว็บไซต์ที่อนุญาต<br/>(Public IPs เท่านั้น)"]

    ws --> fw
    fw -- "TCP 8090" --> llm --> prov
    fw -- "TCP 3128" --> eg --> site
    fw -- "ทราฟฟิกอื่นทั้งหมด" --> drop
```

### โครงสร้างการทำงานของทีม AI

```mermaid
flowchart TD
    emp["พนักงาน<br/>(/_platform/team)"]
    desk["โต๊ะทำงาน (Desk / Workspace)<br/>(DeepSeek Harness)"]
    rooms["ห้องประชุม (Rooms & Group Calls)<br/>(คุยร่วมกับ AI หลายตัว)"]
    tm["เพื่อนร่วมงาน AI (Teammates)<br/>(บทบาท · ความจำ · เสียงพูด)"]
    pc["Teammate Computer<br/>(เบราว์เซอร์ส่วนตัว + แชร์ไฟล์)"]
    skills["Skills & Programs<br/>(สกิลที่ผ่านการสแกน · งานตั้งเวลา)"]
    mcp["Connectors & MCP<br/>(เชื่อมต่อระบบภายนอก)"]

    emp --> desk
    emp --> rooms
    desk --> tm
    rooms --> tm
    tm --> pc
    tm --> skills
    tm --> mcp
```

### ตารางบริการภายในระบบ

| บริการ | Image | หน้าที่ | เครือข่าย |
|---|---|---|---|
| `caddy` | `caddy:2-alpine` | Reverse proxy HTTPS, กรอง IP หน้า Admin, ซ่อน secret ใน log | Host `:80`, `:443`, `:8443` ↔ `edge` |
| `platform` | `dsh-platform:latest` | Control plane: User (`:8080`), Admin (`:8081`), LLM Proxy (`:8090`), Egress Proxy (`:3128`) | `edge`, `backend`, `search`, `dsh-users` (`172.30.0.2`) |
| `postgres` | `postgres:17-bookworm` | ฐานข้อมูลหลัก (ผู้ใช้, กลุ่ม, คีย์เข้ารหัส, ทีม, ห้อง, การใช้งาน, audit log) | `backend` (internal) |
| `searxng` | `searxng/searxng` | ระบบค้นหาเว็บ JSON แบบ self-hosted | `search` (internal), `search-out` (public เท่านั้น) |
| `voice` *(ทางเลือก)* | `dsh-voice:1` | เซิร์ฟเวอร์เสียงบน GPU: Faster-Whisper large-v3 turbo + VoxCPM2 | `backend` (internal, offline) |
| `dsh-u-*` | `dsh-user:<tag>` | Workspace ของผู้ใช้แต่ละคนบน gVisor (`runsc`) พร้อม volume `/data` | `dsh-users` (internal แยกอิสระ) |
| `dsh-pc-*` | `dsh-computer:<tag>` | คอมพิวเตอร์ส่วนตัวของ AI Teammate พร้อมเบราว์เซอร์และ noVNC | `dsh-users` (internal แยกอิสระ) |

## รูปแบบการใช้งานแต่ละส่วน

### 1. การเข้าใช้งานครั้งแรกและ Admin Console

1. หลังติดตั้งเสร็จ ดูชื่อผู้ใช้ (`owner`) และรหัสผ่านเริ่มต้น (`BOOTSTRAP_PASSWORD`) จากไฟล์ `deploy/.env`
2. เปิดหน้า Admin Console ที่ **`https://<server-ip>:8443`**
   - Caddy ใช้ใบรับรอง Local CA (`tls internal`) สามารถนำไฟล์ `deploy/caddy-root-ca.crt` ไปติดตั้งเชื่อถือบนเครื่องผู้ใช้ได้ (ดูรายละเอียดใน [docs/operations.md](docs/operations.md))
3. ล็อกอิน เปลี่ยนรหัสผ่านใหม่ และผูก **Google Authenticator (2FA)**

### 2. การตั้งค่าโมเดล, Provider และ Web Search

ในหน้า **Admin Console → Models & providers**:
- เพิ่มผู้ให้บริการที่รองรับ Anthropic API (เช่น `https://api.deepseek.com/anthropic` หรือ Private LLM Gateway ภายในองค์กร พร้อมแนบ CA `.crt`/`.pem` ได้)
- กด **Test connection** และ **Sync models** เพื่อดึงรายการโมเดลและเลือกเปิดใช้งานเฉพาะโมเดลที่ต้องการ
- ตั้งค่า **Web search** เลือกระหว่าง **Organisation search (SearXNG ในเครื่อง)**, โมเดลที่ค้นเว็บได้ หรือปิดใช้งาน แล้วกด **Test search**

### 3. การจัดการผู้ใช้, กลุ่มสิทธิ์, โควตา และ 2FA

- **Groups & policies:** กำหนดโควตา Token, โมเดลที่อนุญาต, ชุดเครื่องมือ (`minimal`, `chat`, `standard`, `cordis`, `ptc`), เว็บที่ออกได้ และทรัพยากรของ Workspace
- **Test as a member:** ทดสอบสิทธิ์ของกลุ่มใดก็ได้จากบัญชีแอดมินทันทีโดยไม่ต้องสร้างบัญชีเพิ่ม
- **Users:** เพิ่มพนักงานใหม่ ระบบจะสร้างลิงก์เชิญแบบใช้ครั้งเดียว (หมดอายุใน 72 ชม.) ให้พนักงานตั้งรหัสผ่านและผูก 2FA เอง

### 4. หน้าผู้ใช้และ My AI Team

พนักงานเข้าใช้งานที่ **`https://<server-ip>`** (`/_platform/login`) เมื่อเข้าสู่ระบบจะพบหน้า **My AI Team** (`/_platform/team`):
- **Desk / Workspace:** เปิดใช้งาน DeepSeek Harness ส่วนตัวพร้อมพื้นที่เก็บไฟล์ถาวร (`/data`)
- **Rooms:** สร้างห้องทำงานเพื่อคุยและประสานงานกับเพื่อนร่วมงาน AI หลายตัวพร้อมกัน
- **Projects & Files:** ติดตามงานแบบหลายขั้นตอนและแลกเปลี่ยนไฟล์กับทีม AI

### 5. คอมพิวเตอร์ของเพื่อนร่วมงาน AI (noVNC)

AI Teammate ที่ต้องเปิดเว็บหรือทำงานผ่านเบราว์เซอร์สามารถเปิดใช้งาน **Teammate Computer**:
- รันแยกใน gVisor container (`dsh-computer`) พร้อมโปรไฟล์เบราว์เซอร์ถาวรและโฟลเดอร์ที่แชร์กับผู้ใช้
- ดูหน้าจอหรือเข้าไปควบคุมแทนแบบเรียลไทม์ผ่าน **noVNC** บนเบราว์เซอร์
- กำหนดสิทธิ์การเข้าเว็บแยกแต่ละตัวได้ (เฉพาะเว็บที่อนุญาต หรือเว็บสาธารณะทั้งหมด โดยบล็อก IP ภายในองค์กรเสมอ)

### 6. การโทรคุยเสียงและสั่งงานด้วยเสียง

เมื่อเปิดใช้งาน profile `voice`:
- กดโทรคุยกับ AI Teammate แบบตัวต่อตัวหรือแบบกลุ่ม รองรับทั้ง **ภาษาไทยและภาษาอังกฤษ**
- ประมวลผลเสียงด้วย **Whisper large-v3 turbo** และสังเคราะห์เสียงพูดด้วย **VoxCPM2** ที่ปรับแต่งเสียงแต่ละตัวละครได้ใน **Admin Console → Voices**
- ข้อมูลเสียงทั้งหมดประมวลผลภายในเครื่องแบบ offline (`HF_HUB_OFFLINE=1`)

### 7. Skills, Connectors และ Programs

- **Skill library:** เพิ่มและเผยแพร่ Skill ใช้งานร่วมกันในองค์กร พร้อมระบบสแกนความปลอดภัยก่อนเผยแพร่
- **Connectors:** เชื่อมต่อบริการภายนอกและ MCP Server ภายใต้การอนุมัติของแอดมิน
- **Programs:** ตั้งเวลาให้ AI Teammate ทำงานอัตโนมัติตามรอบเวลา พร้อมจำกัดงบประมาณและระยะเวลาเก็บผลลัพธ์

### 8. การดูแลระบบ: Backup, Watchdog และการอัปเกรด

- **Backup:** รันอัตโนมัติทุกวันเวลา 02:15 UTC (`deploy/backup.sh` ผ่าน `dsh-platform-backup.timer`)
- **Watchdog:** ตรวจสอบและกู้คืนบริการที่หยุดทำงานทุก 2 นาที (`deploy/watchdog.sh`)
- **อัปเกรด Workspace Image:** สร้าง image ใหม่ด้วย `deploy/build-user-image.sh` ทดสอบแบบ **Canary** ในหน้า **Admin Console → Releases** ก่อนปล่อยให้ทุกคน
- **Staging:** ทดสอบการอัปเดตแพลตฟอร์มแยกต่างหากด้วย `deploy/staging.sh`

## เริ่มต้นติดตั้งอย่างรวดเร็ว

### ความต้องการของระบบ

- **ระบบปฏิบัติการ:** Ubuntu 24.04 LTS (`x86_64`)
- **ทรัพยากร:** CPU 8+ cores, RAM 16+ GB (แนะนำ 24+ GB หากใช้ Voice), พื้นที่ว่าง 100+ GB
- **GPU (ทางเลือก):** NVIDIA GPU (เช่น RTX 4090) พร้อม NVIDIA Container Toolkit CDI (`nvidia-ctk cdi generate`) สำหรับระบบเสียง

### ติดตั้งด้วยคำสั่งเดียว

โคลนโปรเจ็คลงบนเซิร์ฟเวอร์ Ubuntu 24.04 แล้วรัน `install.sh`:

```bash
git clone https://github.com/bluebox-dev/Ai-Company.git
cd Ai-Company
sudo ./install.sh <IP-หรือ-Domain-ของเซิร์ฟเวอร์>
```

หากต้องการเปิดใช้งานระบบเสียงบน GPU ด้วย:

```bash
sudo ./install.sh <IP-หรือ-Domain-ของเซิร์ฟเวอร์> --with-voice
```

สคริปต์จะติดตั้ง Docker, gVisor (`runsc`) และ Node.js 24 ให้โดยอัตโนมัติ (ถ้ายังไม่มี), สร้างไฟล์ `deploy/.env` พร้อมคีย์สุ่มใหม่ (ไม่เขียนทับไฟล์เดิม), สร้าง image `dsh-user` และ `dsh-computer`, สตาร์ท Docker Compose stack, ตั้งค่า firewall แยกเครือข่าย workspace และเปิดใช้งาน timer สำหรับ watchdog กับ backup ให้ครบถ้วน

ดูตัวแปรการตั้งค่าทั้งหมดได้ที่ [deploy/.env.example](deploy/.env.example) และคู่มือเต็มที่ [docs/operations.md](docs/operations.md)

## โครงสร้างไฟล์ใน Repository

```text
.
├── Dockerfile                สร้าง Control Plane (React UI + Node 24 Server)
├── install.sh                สคริปต์ติดตั้งครบจบในคำสั่งเดียวสำหรับ Ubuntu 24.04
├── server/                   Backend Control Plane (Node.js 24 + TypeScript)
├── web/                      Frontend Portal & Admin Console (React 19 + Vite)
├── images/                   Dockerfile ของ Workspace (dsh), Teammate Computer และ Voice Server
├── deploy/                   Docker Compose, Caddyfile, .env.example, Firewall, Backup, Watchdog
├── test/                     ชุดทดสอบ E2E, Security, Voice, Rooms และ Workforce
├── tools/characters/         เครื่องมือและไฟล์ตัวละคร AI
├── docs/                     คู่มือดูแลระบบ (operations.md) และแผนภาพระบบ (system-diagram.html)
├── LICENSE                   GNU AGPL v3.0
└── NOTICE                    ข้อมูลลิขสิทธิ์และซอฟต์แวร์โอเพนซอร์สที่ใช้ร่วมกัน
```

## สิ่งที่ไม่ได้รวมไว้ใน Repository นี้

รหัสผ่าน คีย์เข้ารหัส ใบรับรอง และข้อมูลการใช้งานจะถูกสร้างขึ้นใหม่บนเซิร์ฟเวอร์ตอนติดตั้งและไม่ถูกเก็บไว้ใน Git:

| รายการที่ไม่ได้รวมไว้ | ตำแหน่งบนเซิร์ฟเวอร์ | สร้างโดย |
|---|---|---|
| รหัสผ่าน DB, `PLATFORM_MASTER_KEY`, คีย์ SearXNG, รหัสผ่านเริ่มต้น, คีย์ Voice | `deploy/.env` | `deploy/init-env.sh` หรือ `install.sh` |
| ใบรับรอง TLS และ Root CA ของ Caddy | volume `caddy_data` และ `deploy/caddy-root-ca.crt` | Caddy ตอนสตาร์ทครั้งแรก |
| API Key ของ LLM Providers และ OAuth Secrets | PostgreSQL (เข้ารหัสด้วย `PLATFORM_MASTER_KEY`) | กรอกผ่าน Admin Console |
| ข้อมูลฐานข้อมูล, Workspace ผู้ใช้, โปรไฟล์เบราว์เซอร์, โมเดลเสียง | Docker volumes (`pgdata`, `dsh-vol-*`, `voice_data`) | การใช้งานปกติ |

## เอกสารเพิ่มเติม

- [docs/operations.md](docs/operations.md) — คู่มือการติดตั้งและดูแลระบบเชิงลึก
- [docs/system-diagram.html](docs/system-diagram.html) — แผนภาพสถาปัตยกรรมระบบแบบ Interactive HTML (ภาษาไทย)

## ผู้ร่วมพัฒนา (Contributors)

- **Thanakorn Kriangudom** ([@bluebox-dev](https://github.com/bluebox-dev)) — ผู้ริเริ่ม ออกแบบสถาปัตยกรรม และพัฒนาหลัก
- **Antigravity** (Google DeepMind) — ร่วมพัฒนา, จัดเตรียมระบบติดตั้ง/Packaging, แผนภาพสถาปัตยกรรม และเอกสารคู่มือ

## สัญญาอนุญาต (License)

Copyright (C) 2026–2027 Thanakorn Kriangudom

ออกแบบและพัฒนาโดย Thanakorn Kriangudom ([@bluebox-dev](https://github.com/bluebox-dev)) ร่วมกับ **Antigravity (Google DeepMind)**

เผยแพร่ภายใต้สัญญาอนุญาต [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-or-later`) ดูรายละเอียดลิขสิทธิ์เพิ่มเติมใน [NOTICE](NOTICE)
