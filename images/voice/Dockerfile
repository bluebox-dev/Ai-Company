# The organisation's voice server: VoiceStudio (github.com/debpalash/VoiceStudio, AGPL-3.0) with the VoxCPM2 engine
# added, because its model (openbmb/VoxCPM2) is Apache-2.0 and speaks Thai. VoiceStudio's default model, OmniVoice,
# is for noncommercial use only and is not used here.
FROM ghcr.io/debpalash/voicestudio:stable
RUN pip install --no-cache-dir "voxcpm==2.0.3" "numpy==2.0.2" && python -c "import voxcpm"
