# Stone Lamp

A battery night lamp that lights a natural stone from below, and the Android app that controls it over Bluetooth LE.

![Lamp renders](images/preview.png)

| Folder | What is in it |
|---|---|
| [`android/`](android) | The phone app: Kotlin and Compose, built with the Kotlin Toolchain |
| [`firmware/`](firmware) | The lamp's program for the nRF52840: C, Zephyr / nRF Connect SDK v3.4.3 |
| [`images/`](images) | Pictures of the lamp |

## Build

    cd android && ./kotlin build
    cd firmware && make build

Open the `android` folder in Android Studio, not the top folder. In `firmware`, `make` alone lists all targets.

Both halves are work in progress: the lamp runs on a breadboard, and the app does not talk to it yet.
