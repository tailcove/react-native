<a href="https://tailcove.dev/docs/sending-logs/react-native"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/react-native-dark.svg"><source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/react-native-light.svg"><img alt="@tailcove/react-native: Tailcove for React Native. Version, runtime support, size and license." src="https://raw.githubusercontent.com/tailcove/.github/main/profile/assets/packages/react-native-dark.svg" width="100%"></picture></a>

## Introduction

`@tailcove/react-native` sends logs from your React Native or Expo app to Tailcove, along with uncaught JavaScript errors and unhandled promise rejections, each with the last 20 steps before it. A crash is saved and sent on the next launch if the app dies first, and secrets are masked on the phone before anything is sent.

## Installation

```bash
npm install @tailcove/react-native @react-native-async-storage/async-storage
```

No native module: works in Expo (managed and bare) and React Native 0.70 or later. AsyncStorage is optional and keeps unsent lines across restarts.

## Official documentation

Setup, options and examples for Tailcove for React Native are in the [Tailcove documentation](https://tailcove.dev/docs/sending-logs/react-native).

## Contributing

Thank you for considering contributing to Tailcove for React Native! Please read the [contribution guide](https://github.com/tailcove/.github/blob/main/CONTRIBUTING.md) before you open a pull request.

## Code of conduct

To keep the Tailcove community welcoming to everyone, please review and follow the [Code of Conduct](https://github.com/tailcove/.github/blob/main/CODE_OF_CONDUCT.md).

## Security vulnerabilities

Please review [our security policy](https://github.com/tailcove/.github/blob/main/SECURITY.md) on how to report a security vulnerability. Don't open a public issue for one.

## License

Tailcove for React Native is open-source software licensed under the [MIT license](https://github.com/tailcove/react-native/blob/main/LICENSE).
