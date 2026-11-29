import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = UIColor(red: 0.01, green: 0.02, blue: 0.05, alpha: 1)
        window.rootViewController = AtlasViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}
