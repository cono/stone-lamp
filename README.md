# Stone Lamp

A battery night lamp that lights a natural stone from below, and the Android app that controls it over Bluetooth LE.

![Lamp renders](images/preview.png)

| Folder | What is in it |
|---|---|
| [`android/`](android) | The phone app: Kotlin and Compose, built with the Kotlin Toolchain |
| [`firmware/`](firmware) | The lamp's program for the nRF52840: C, Zephyr / nRF Connect SDK v3.4.3 |
| [`cli/`](cli) | Controls the lamp from a Linux computer, for testing |
| [`playground/`](playground) | Try light effects in the browser. Also describes the format of the programs |
| [`images/`](images) | Pictures of the lamp |

## Build

    cd android && ./kotlin build
    cd firmware && make build

Open the `android` folder in Android Studio, not the top folder. In `firmware`, `make` alone lists all targets.

Both halves are work in progress: the lamp runs on a breadboard, and the app does not talk to it yet. Until it does, `cli/lamp` plays the phone's part.

## Licence

[MIT](LICENSE): use it, change it, share it or sell it, for any purpose. Just keep the copyright and licence text with copies of the code.

The `android/kotlin` and `android/kotlin.bat` scripts come from JetBrains and stay under their own Apache 2.0 licence.

## Support Hacklab

I'm a member of [Hacklab](https://hacklab.kyiv.ua/en/about/), a non-profit hackerspace in Kyiv. If you like this project, please consider [donating to Hacklab](https://hacklab.kyiv.ua/en/donate/). Donations pay for its rent, bills and equipment, and help keep it open to everyone. This is entirely optional: the project is free to use either way.
