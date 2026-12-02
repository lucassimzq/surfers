import UIKit

/// Screens that hide the system back button (the task screen's back is arrow + avatar) would lose the swipe from
/// the left edge to go back. This keeps that swipe working on every pushed screen.
/// Not yet tried on a device: if a screen ever needs the swipe off, give it its own check here.
extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
    override open func viewDidLoad() {
        super.viewDidLoad()
        interactivePopGestureRecognizer?.delegate = self
    }

    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        viewControllers.count > 1
    }
}
