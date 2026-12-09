# Project Governance

This document defines the governance model for **Tawassul-V2**, a multi-agent team runtime plugin for OpenCode. To maintain a cohesive architecture, strict quality gates, and decisive technical direction, this project operates under the **Benevolent Dictator for Life (BDFL)** governance model.

## 1. Roles and Responsibilities

### Project Lead (BDFL)
* **Current BDFL:** **HtoZ27** (`@HtoZ27`)
* **Responsibilities:** The BDFL defines the overall product vision, sets architectural boundaries, approves breaking changes and release cuts, manages the core agent roster and tool surface, and serves as the final arbiter in technical and community disputes.

### Maintainers
* **Appointment:** Maintainers are appointed (and may be removed) by the BDFL based on sustained, high-quality contributions and alignment with the project's engineering standards.
* **Responsibilities:** Maintainers have write access to the repository. They triage issues, review pull requests against the gate table in `CONTRIBUTING.md`, enforce code quality, and mentor contributors.

### Contributors
* **Definition:** Anyone who contributes to Tawassul-V2 through code, documentation, bug reports, proof suites, or community support.
* **Responsibilities:** Contributors must follow the repository standards outlined in `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md`, together with the mandatory development rules this repository enforces.

---

## 2. Decision-Making Process

1. **Open Discussion:** Major features, new base agents, tool surface expansions, or architectural shifts should be proposed via GitHub Issues or Discussions to gather feedback before implementation.
2. **Quality Gates:** All code and documentation proposals must pass the gates in `CONTRIBUTING.md` (`npm run verify` and the CI proof shards) before merge; a green CI run does not replace the local smoke check before a release.
3. **Consensus Seeking:** Maintainers and contributors are encouraged to resolve day-to-day technical decisions through constructive review and rough consensus.
4. **Final Authority (Tie-Breaker):** If a discussion reaches a stalemate, or if a proposed change conflicts with the local-first design, runtime stability, or core philosophy of Tawassul-V2, the **BDFL** holds the final say and full veto power.

---

## 3. Code of Conduct and Security Enforcement

* **Community Standards:** The BDFL and Maintainers are responsible for upholding a welcoming and respectful environment in accordance with `CODE_OF_CONDUCT.md`.
* **Security Reports:** Suspected vulnerabilities must not be disclosed publicly. Follow the private reporting instructions in `SECURITY.md`.

---

## 4. Amendments and Succession

* **Amendments:** The BDFL reserves the right to update or modify this governance document as Tawassul-V2 evolves, with notice documented in `CHANGELOG.md`.
* **Delegation:** The BDFL may temporarily or permanently delegate review or release authority to trusted Maintainers.
* **Succession:** In the event that the BDFL steps down, becomes incapacitated, or is completely inactive for more than **6 months**, active Maintainers (or core contributors if no Maintainers are active) may coordinate to appoint a new Project Lead or transition the repository to a committee-based governance model.

