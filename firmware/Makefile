NCS_VERSION := v3.4.3
export ZEPHYR_BASE := $(HOME)/ncs/$(NCS_VERSION)/zephyr

# Not xiao_ble/nrf52840/sense: that target ignores source/boards/xiao_ble.*,
# which hold the pins and the fix that keeps the board from getting very hot.
TARGET := xiao_ble
LABEL  := XIAO-SENSE
APP    := source
BUILD  := build-xiao
HOST   := build-host
WAIT   ?= 30
SHELL_CMD := $(shell echo $$SHELL)

OUT   := $(BUILD)/$(APP)/zephyr
DRIVE := /dev/disk/by-label/$(LABEL)
NCS   := nrfutil sdk-manager toolchain launch --ncs-version $(NCS_VERSION) --
WEST  := $(NCS) west
# west can't continue after a failed configuration, so start clean then
FRESH := $(if $(wildcard $(BUILD)/build.ninja),,-p always)

.PHONY: build check-heat test mount flash check-start shell clean
.NOTPARALLEL:

##@ Development
build: ## Build the firmware and check that the heat fix is in it
	$(WEST) build $(FRESH) -d $(BUILD) -b $(TARGET) $(APP)
	@$(MAKE) --no-print-directory check-heat

# With either DC-DC converter on, this board gets very hot within a minute.
# Looks at the build result, so it also catches an overlay that was not used.
check-heat:
	@awk '/reg0: regulator@/ { r = 0 } /reg1: regulator@/ { r = 1 } /};/ { r = "" } \
		r == "0" && /status = "disabled"/ { a = 1 } \
		r == "1" && /regulator-initial-mode = < 0x0 >/ { b = 1 } \
		END { exit !(a && b) }' $(OUT)/zephyr.dts || { \
		echo "STOP: a DC-DC converter is on in this build, the XIAO would get very hot."; \
		echo "Check reg0 and reg1 in $(APP)/boards/xiao_ble.overlay."; exit 1; }
	@echo "Heat fix is in: both DC-DC converters are off."

# Plain C with no Zephyr, so this computer's compiler can build and check it.
test: ## Test the lamp's logic on this computer
	@mkdir -p $(HOST)
	gcc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -I$(APP)/src \
		-o $(HOST)/host test/host.c \
		$(addprefix $(APP)/src/,program.c player.c button.c modes.c effects.c) -lm
	node --test test/test.js

shell: ## Open your shell with the toolchain ready, for manual west commands
	@echo "Toolchain $(NCS_VERSION) shell. Type exit to leave."
	@env -u MAKEFLAGS -u MFLAGS -u MAKELEVEL $(NCS) env $(SHELL_CMD) || true

clean: ## Delete the build folders
	rm -rf $(BUILD) $(HOST)

##@ Board
mount: ## Wait for the bootloader drive and mount it
	@if [ ! -e $(DRIVE) ]; then \
		echo "Put the XIAO in bootloader mode (waiting $(WAIT) s for $(LABEL))..."; \
		n=0; while [ ! -e $(DRIVE) ]; do \
			n=$$((n+1)); [ $$n -le $(WAIT) ] || { echo "$(LABEL) did not appear."; exit 1; }; \
			sleep 1; \
		done; \
	fi
	@findmnt -S "$$(readlink -f $(DRIVE))" >/dev/null || udisksctl mount -b $(DRIVE)

flash: build mount ## Build, mount and copy the firmware to the XIAO
	@dir="$$(findmnt -nro TARGET -S "$$(readlink -f $(DRIVE))")"; \
		echo "Copying to $$dir"; cp $(OUT)/zephyr.uf2 "$$dir/" && { sync -f "$$dir" 2>/dev/null || true; }
	@$(MAKE) --no-print-directory check-start

# cp can't tell whether the program arrived. After a whole copy the board starts
# it and the drive goes away; after a broken one the drive comes back. Linux
# reports write errors in both cases, so they say nothing.
check-start:
	@n=0; while [ -e $(DRIVE) ]; do \
		n=$$((n+1)); [ $$n -le 20 ] || { echo "NOT flashed: the board did not restart. Try again."; exit 1; }; \
		sleep 1; \
	done
	@n=0; while [ $$n -lt 5 ]; do \
		[ ! -e $(DRIVE) ] || { echo "NOT flashed: the copy broke off. Check the cable, then try again."; exit 1; }; \
		n=$$((n+1)); sleep 1; \
	done
	@echo "The board has left the bootloader. If the LED showed red, green, blue, it is flashed. If not, try again."

##- WAIT=60   Seconds to wait for the drive, default 30

##@ Help
help: ## Show this message (the default target)
	@printf "\n  \033[1m%s\033[0m — %s\n" "stone-lamp" "Lamp test on the breadboard, XIAO nRF52840"
	@printf "  Usage: \033[36mmake <target>\033[0m\n"
	@awk ' \
		function row(name, desc) { printf "    \033[36m%-22s\033[0m %s\n", name, desc } \
		/^##@ / { printf "\n  \033[1;33m%s\033[0m\n", substr($$0, 5); next } \
		/^##- / { sub(/^##- +/, ""); name = $$1; sub(/^[^ ]+ */, ""); row(name, $$0); next } \
		/^[a-zA-Z0-9_][^:=#]*::?([^:=].*)?## / { name = $$0; sub(/ *:.*/, "", name); \
		          row(name, substr($$0, index($$0, "## ") + 3)); next } \
	' $(firstword $(MAKEFILE_LIST))
	@printf "\n"

.PHONY: help
.DEFAULT_GOAL := help
