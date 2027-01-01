cmake_minimum_required(VERSION 3.20)
find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(stone_lamp)
target_sources(app PRIVATE
	src/main.c
	src/button.c
	src/effects.c
	src/led.c
	src/modes.c
	src/player.c
	src/program.c
	src/radio.c
	src/store.c
)

# program.c calculates a few things in double on purpose, to match the playground
set_source_files_properties(src/program.c PROPERTIES COMPILE_OPTIONS -Wno-double-promotion)
